import { ApigraftError } from "../contracts/envelopes.js";

export interface OriginRateLimiterOptions {
	capacity?: number;
	refillPerSec?: number;
	nowFn?: () => number;
}

interface BucketState {
	tokens: number;
	lastRefillMs: number;
}

/** Outbound per-origin token-bucket rate limiter. */
export class OriginRateLimiter {
	private readonly capacity: number;
	private readonly refillPerSec: number;
	private readonly nowFn: () => number;
	private readonly buckets = new Map<string, BucketState>();

	constructor(options: OriginRateLimiterOptions = {}) {
		this.capacity = options.capacity ?? 20;
		this.refillPerSec = options.refillPerSec ?? 10;
		this.nowFn = options.nowFn ?? (() => Date.now());
	}

	consume(origin: string): void {
		const now = this.nowFn();
		const state = this.buckets.get(origin) ?? {
			tokens: this.capacity,
			lastRefillMs: now,
		};
		const elapsedSec = Math.max(0, (now - state.lastRefillMs) / 1000);
		state.tokens = Math.min(
			this.capacity,
			state.tokens + elapsedSec * this.refillPerSec,
		);
		state.lastRefillMs = now;

		if (state.tokens < 1) {
			this.buckets.set(origin, state);
			throw new ApigraftError(
				"RATE_LIMITED",
				`Outbound rate limit exceeded for origin '${origin}'.`,
				true,
				"Wait briefly before retrying.",
			);
		}
		state.tokens -= 1;
		this.buckets.set(origin, state);
	}
}

export interface InboundRateLimiterOptions {
	maxRequests?: number;
	windowMs?: number;
	nowFn?: () => number;
}

interface WindowState {
	count: number;
	windowStartMs: number;
}

/** Fixed-window inbound rate limiter for loopback server endpoints. */
export class InboundRateLimiter {
	private readonly maxRequests: number;
	private readonly windowMs: number;
	private readonly nowFn: () => number;
	private readonly windows = new Map<string, WindowState>();

	constructor(options: InboundRateLimiterOptions = {}) {
		this.maxRequests = options.maxRequests ?? 120;
		this.windowMs = options.windowMs ?? 60_000;
		this.nowFn = options.nowFn ?? (() => Date.now());
	}

	consume(key: string): void {
		const now = this.nowFn();
		const current = this.windows.get(key);
		if (!current || now - current.windowStartMs >= this.windowMs) {
			this.windows.set(key, { count: 1, windowStartMs: now });
			return;
		}
		if (current.count >= this.maxRequests) {
			throw new ApigraftError(
				"RATE_LIMITED",
				`Inbound rate limit exceeded for '${key}'.`,
				true,
				"Slow down requests to the loopback server.",
			);
		}
		current.count += 1;
	}
}

interface CacheEntry {
	expiresAtMs: number;
	value: unknown;
}

/** Bounded local TTL response cache for read-only calls (--max-age). */
export class ResponseTtlCache {
	private readonly maxEntries: number;
	private readonly nowFn: () => number;
	private readonly entries = new Map<string, CacheEntry>();

	constructor(options: { maxEntries?: number; nowFn?: () => number } = {}) {
		this.maxEntries = options.maxEntries ?? 250;
		this.nowFn = options.nowFn ?? (() => Date.now());
	}

	get(key: string): { hit: true; value: unknown } | { hit: false } {
		const entry = this.entries.get(key);
		if (!entry) {
			return { hit: false };
		}
		if (this.nowFn() > entry.expiresAtMs) {
			this.entries.delete(key);
			return { hit: false };
		}
		return { hit: true, value: entry.value };
	}

	set(key: string, value: unknown, ttlMs: number): void {
		if (ttlMs <= 0) {
			return;
		}
		if (this.entries.size >= this.maxEntries) {
			const oldestKey = this.entries.keys().next().value;
			if (oldestKey !== undefined) {
				this.entries.delete(oldestKey);
			}
		}
		this.entries.set(key, {
			expiresAtMs: this.nowFn() + ttlMs,
			value,
		});
	}
}
