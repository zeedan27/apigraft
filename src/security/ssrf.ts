import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { ApigraftError } from "../contracts/envelopes.js";

export type DnsLookupFn = (
	hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

export interface SafeFetchOptions {
	method?: string;
	headers?: Record<string, string>;
	body?: string;
	timeoutMs?: number;
	maxBytes?: number;
	maxRedirects?: number;
	allowLocal?: boolean;
	lookupFn?: DnsLookupFn;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const SENSITIVE_REDIRECT_HEADERS = new Set([
	"authorization",
	"cookie",
	"proxy-authorization",
	"x-api-key",
	"x-auth-token",
	"api-key",
	"apikey",
]);

function parseIpv4(ip: string): number[] | null {
	const parts = ip.split(".");
	if (parts.length !== 4) {
		return null;
	}
	const nums = parts.map((p) => Number(p));
	if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
		return null;
	}
	return nums;
}

function isBlockedIpv4Octets(octets: number[]): boolean {
	const [a = 0, b = 0] = octets;
	if (a === 0 || a === 10 || a === 127) {
		return true;
	}
	if (a === 169 && b === 254) {
		return true;
	}
	if (a === 172 && b >= 16 && b <= 31) {
		return true;
	}
	if (a === 192 && b === 168) {
		return true;
	}
	if (a === 100 && b >= 64 && b <= 127) {
		return true;
	}
	if (a >= 224) {
		return true;
	}
	return false;
}

function parseIpv6Hextets(rawIp: string): number[] | null {
	const zoneStripped = rawIp.split("%")[0] ?? rawIp;
	const halves = zoneStripped.split("::");
	if (halves.length > 2) {
		return null;
	}
	const expandSide = (side: string): number[] | null => {
		if (!side) {
			return [];
		}
		const tokens = side.split(":");
		const out: number[] = [];
		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i] ?? "";
			if (token.includes(".")) {
				if (i !== tokens.length - 1) {
					return null;
				}
				const octets = parseIpv4(token);
				if (!octets) {
					return null;
				}
				out.push(((octets[0] ?? 0) << 8) | (octets[1] ?? 0));
				out.push(((octets[2] ?? 0) << 8) | (octets[3] ?? 0));
			} else {
				if (!/^[0-9a-f]{1,4}$/i.test(token)) {
					return null;
				}
				out.push(Number.parseInt(token, 16));
			}
		}
		return out;
	};

	const left = expandSide(halves[0] ?? "");
	if (!left) {
		return null;
	}
	if (halves.length === 1) {
		return left.length === 8 ? left : null;
	}
	const right = expandSide(halves[1] ?? "");
	if (!right) {
		return null;
	}
	const missing = 8 - (left.length + right.length);
	if (missing < 1) {
		return null;
	}
	return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/** Returns true when an IPv4 or IPv6 address belongs to a private, loopback, link-local, or metadata range. */
export function isBlockedIp(rawIp: string): boolean {
	const ip = rawIp.trim().toLowerCase();
	const version = isIP(ip);
	if (version === 4) {
		const octets = parseIpv4(ip);
		return octets ? isBlockedIpv4Octets(octets) : true;
	}
	if (version === 6) {
		const h = parseIpv6Hextets(ip);
		if (!h) {
			return true;
		}
		const allZeroPrefix =
			h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
		// :: (unspecified) and ::1 (loopback)
		if (
			allZeroPrefix &&
			h[5] === 0 &&
			h[6] === 0 &&
			(h[7] === 0 || h[7] === 1)
		) {
			return true;
		}
		// ::ffff:0:0/96 (IPv4-mapped) and ::/96 (IPv4-compatible)
		if (allZeroPrefix && (h[5] === 0xffff || h[5] === 0)) {
			const octets = [
				((h[6] ?? 0) >> 8) & 0xff,
				(h[6] ?? 0) & 0xff,
				((h[7] ?? 0) >> 8) & 0xff,
				(h[7] ?? 0) & 0xff,
			];
			return isBlockedIpv4Octets(octets);
		}
		const first = h[0] ?? 0;
		if ((first & 0xfe00) === 0xfc00) {
			return true;
		}
		if ((first & 0xffc0) === 0xfe80) {
			return true;
		}
		if ((first & 0xff00) === 0xff00) {
			return true;
		}
		return false;
	}
	return true;
}

interface ResolvedTarget {
	url: URL;
	pinnedIp?: { address: string; family: number };
}

async function resolveAndValidateTarget(
	rawUrl: string,
	allowLocal: boolean,
	lookupFn: DnsLookupFn,
): Promise<ResolvedTarget> {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch (error) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid URL: ${rawUrl}`,
			false,
			"Provide a valid http:// or https:// URL.",
			{ cause: error },
		);
	}

	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new ApigraftError(
			"SSRF_BLOCKED",
			`Unsupported URL protocol '${parsed.protocol}'.`,
			false,
			"Only http: and https: URLs are permitted.",
		);
	}

	if (parsed.username || parsed.password) {
		throw new ApigraftError(
			"SSRF_BLOCKED",
			"Embedded URL credentials are prohibited.",
			false,
			"Pass credentials via AuthPolicy instead of the URL.",
		);
	}

	const host = parsed.hostname.replace(/^\[|\]$/g, "");
	const ipVersion = isIP(host);
	if (ipVersion !== 0) {
		if (!allowLocal && isBlockedIp(host)) {
			throw new ApigraftError(
				"SSRF_BLOCKED",
				`Target IP '${host}' is in a blocked private/loopback/metadata range.`,
				false,
				"Pass --allow-local explicitly if targeting a local service.",
			);
		}
		return { url: parsed, pinnedIp: { address: host, family: ipVersion } };
	}

	const resolved = await lookupFn(host);
	if (resolved.length === 0) {
		throw new ApigraftError(
			"SSRF_BLOCKED",
			`DNS lookup returned no addresses for '${host}'.`,
			false,
			"Verify the hostname resolves publicly.",
		);
	}
	if (!allowLocal) {
		for (const entry of resolved) {
			if (isBlockedIp(entry.address)) {
				throw new ApigraftError(
					"SSRF_BLOCKED",
					`Hostname '${host}' resolved to blocked IP '${entry.address}'.`,
					false,
					"Pass --allow-local explicitly if targeting a local service.",
				);
			}
		}
	}
	return { url: parsed, pinnedIp: resolved[0] };
}

function stripSensitiveHeaders(
	headers: Record<string, string>,
): Record<string, string> {
	const next: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers)) {
		if (SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())) {
			continue;
		}
		next[key] = value;
	}
	return next;
}

function readNodeStreamBounded(
	res: IncomingMessage,
	maxBytes: number,
): Promise<Uint8Array> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		let settled = false;

		res.on("data", (chunk: Buffer) => {
			if (settled) {
				return;
			}
			total += chunk.byteLength;
			if (total > maxBytes) {
				settled = true;
				res.destroy();
				reject(
					new ApigraftError(
						"VALIDATION_ERROR",
						`Response body exceeded maxBytes limit (${maxBytes} bytes).`,
						false,
						"Use --fields or a narrower query to reduce payload size.",
					),
				);
				return;
			}
			chunks.push(chunk);
		});

		res.on("end", () => {
			if (!settled) {
				settled = true;
				resolve(new Uint8Array(Buffer.concat(chunks, total)));
			}
		});

		res.on("error", (err) => {
			if (!settled) {
				settled = true;
				reject(err);
			}
		});
	});
}

function executePinnedRequest(
	target: ResolvedTarget,
	method: string,
	headers: Record<string, string>,
	body: string | undefined,
	timeoutMs: number,
): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		const isHttps = target.url.protocol === "https:";
		const reqFn = isHttps ? httpsRequest : httpRequest;
		const reqHeaders: Record<string, string> = {
			"accept-encoding": "identity",
			...headers,
		};

		const pinned = target.pinnedIp;
		const req = reqFn(
			target.url,
			{
				method,
				headers: reqHeaders,
				timeout: timeoutMs,
				...(isHttps ? { servername: target.url.hostname } : {}),
				...(pinned
					? {
							lookup: (
								_hostname: string,
								opts: { all?: boolean },
								cb: (
									err: NodeJS.ErrnoException | null,
									address: string | Array<{ address: string; family: number }>,
									family?: number,
								) => void,
							) => {
								if (opts?.all) {
									cb(null, [
										{ address: pinned.address, family: pinned.family },
									]);
								} else {
									cb(null, pinned.address, pinned.family);
								}
							},
						}
					: {}),
			},
			(res) => resolve(res),
		);

		req.on("timeout", () => {
			req.destroy(
				new ApigraftError(
					"UPSTREAM_TIMEOUT",
					`Request timed out after ${timeoutMs}ms.`,
					false,
					"Retry read-only operations or increase timeout; never auto-retry writes.",
				),
			);
		});
		req.on("error", (err) => reject(err));

		if (body !== undefined) {
			req.write(body);
		}
		req.end();
	});
}

function toWebHeaders(rawHeaders: IncomingMessage["headers"]): Headers {
	const out = new Headers();
	for (const [key, value] of Object.entries(rawHeaders)) {
		if (Array.isArray(value)) {
			for (const item of value) {
				out.append(key, item);
			}
		} else if (typeof value === "string") {
			out.set(key, value);
		}
	}
	return out;
}

/**
 * Executes an HTTP(S) request with pinned DNS resolution (eliminating DNS-rebinding TOCTOU),
 * hop-by-hop redirect validation, cross-origin credential stripping, timeout, and body cap.
 */
export async function safeFetch(
	rawUrl: string,
	options: SafeFetchOptions = {},
): Promise<Response> {
	const allowLocal = options.allowLocal ?? false;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
	const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
	const lookupFn: DnsLookupFn =
		options.lookupFn ?? ((hostname: string) => lookup(hostname, { all: true }));

	let currentTarget = await resolveAndValidateTarget(
		rawUrl,
		allowLocal,
		lookupFn,
	);
	let currentMethod = options.method ?? "GET";
	let currentHeaders = { ...(options.headers ?? {}) };
	let currentBody = options.body;

	for (let hop = 0; hop <= maxRedirects; hop++) {
		const res = await executePinnedRequest(
			currentTarget,
			currentMethod,
			currentHeaders,
			currentBody,
			timeoutMs,
		);
		const status = res.statusCode ?? 500;
		const locationHeader = res.headers.location;

		if (status >= 300 && status < 400 && locationHeader) {
			res.resume();
			if (hop === maxRedirects) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Exceeded maximum redirects (${maxRedirects}).`,
					false,
					"Check target URL for redirect loops.",
				);
			}
			let nextRawUrl: string;
			try {
				nextRawUrl = new URL(locationHeader, currentTarget.url).toString();
			} catch (error) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Invalid redirect Location header: ${locationHeader}`,
					false,
					"Verify upstream redirect URL.",
					{ cause: error },
				);
			}
			const nextTarget = await resolveAndValidateTarget(
				nextRawUrl,
				allowLocal,
				lookupFn,
			);
			if (nextTarget.url.origin !== currentTarget.url.origin) {
				currentHeaders = stripSensitiveHeaders(currentHeaders);
			}
			if (
				status === 303 ||
				((status === 301 || status === 302) && currentMethod === "POST")
			) {
				currentMethod = "GET";
				currentBody = undefined;
			}
			currentTarget = nextTarget;
			continue;
		}

		const webHeaders = toWebHeaders(res.headers);
		if (NULL_BODY_STATUSES.has(status)) {
			res.resume();
			return new Response(null, {
				status,
				statusText: res.statusMessage ?? "",
				headers: webHeaders,
			});
		}

		const bodyBytes = await readNodeStreamBounded(res, maxBytes);
		return new Response(new Uint8Array(bodyBytes), {
			status,
			statusText: res.statusMessage ?? "",
			headers: webHeaders,
		});
	}

	throw new ApigraftError(
		"VALIDATION_ERROR",
		"Redirect handling terminated unexpectedly.",
		false,
		"Verify target URL.",
	);
}
