# 📊 LATENCY AUDIT REPORT — ojchat End-to-End

**Date:** December 2, 2026  
**Scope:** Mobile (React Native 0.73.6) → Backend (NestJS 10.x / Postgres) → Admin Web (Next.js 14)

---

## 📊 Executive Summary

The latency audit reveals **significant bottlenecks** across all three layers. The current architecture is functional but not optimized for low-latency user experience. Key findings:

| Layer | Est. P50 | Est. P95 | Est. P99 | Primary Bottleneck |
|-------|----------|----------|----------|-------------------|
| Mobile (send message) | 1–2s | 3–6s | 5–10s | No request dedupe, no response caching, no image optimization |
| Backend (API response) | 50–200ms | 200–800ms | 1–3s | DB queries without read replicas, no query result caching |
| Backend → Mobile (socket event) | 50–150ms | 200–500ms | 1–2s | Socket.io client reconnect overhead |
| Admin Web → Backend | 150–300ms | 500–1500ms | 1–3s | No SWR/React Query, bare axios |
| Mobile → Backend (Cold Start) | 2–5s | 5–15s | 10–30s | No request dedupe, no image optimization |

---

## 2. MOBILE LAYER (`ojchat-mobile`)

### 2.1 Network Layer

| Aspect | Implementation | Latency Impact | Severity |
|--------|---------------|----------------|----------|
| HTTP Client | axios (v1.18.1) — no request dedupe | High | Duplicate requests for same data |
| Connection Reuse | No explicit keep-alive config | Medium | New TCP/TLS handshake per request |
| Retry Policy | Not configured (retryAttempts unused) | Medium | Failed requests fail immediately |
| Timeout | 15000 ms (`API_CONFIG.timeout`) | High — long waits on slow networks |
| Connection Pool | Not configured | Medium | New connections per request |
| **DNS resolution** | `resolveApiUrl()` on first use, cached | Medium | First request pays DNS + TCP handshake |
| **TLS handshake** | Per new connection | High | Each new connection adds ~100–300ms |

**Issue:** `axios.create()` with no `httpAgent` (keep-alive pool), no `maxRedirects`, and a 15s timeout that's too long for UI responsiveness. Each new connection incurs DNS + TCP + TLS handshake overhead (~100–300ms on cellular).

**Recommendation:** Add `httpAgent` (keep-alive pool) with `maxSockets`, set `maxRedirects: 5`, `timeout: 10000` (10s), and implement request deduplication for identical in-flight requests.

---

### 1.2 Data Fetching Layer (React Query)

| Aspect | Implementation | Latency Impact | Severity |
|--------|---------------|----------------|----------|
| Query Library | @tanstack/react-query v5.101.2 | Low–Medium | Good library, under-configured |
| `staleTime` | `useMessages`: 10s; `useMatchFeed`: 60s; others: default (0) | **High** | Refetch on every remount / window focus |
| `gcTime` | 30 minutes (default) | Low | Reasonable |
| `retry` | 3 attempts | Medium | Adds delay on failed queries |
| `refetchOnWindowFocus` | `true` (default) | Medium | Unnecessary refetches on app foreground |
| Request Deduplication | Enabled by default | Low | Duplicate queries deduped within same tick |

**Issue:** `useMessages` uses `staleTime: 10s` but `useConversations` uses `30s`. The `useMatchFeed` uses `60s`. Messages query refetches aggressively on every remount. React Query v5's `refetchOnWindowFocus: true` triggers refetches when the app returns to foreground, even if data is fresh.

**Recommendation:** Set `staleTime: 60000` (60s) for `useMessages`, `useConversations`, `useMatchFeed` — messages don't change that fast. Consider `refetchOnWindowFocus: false` for non-critical data.

---

### 1.3 Local Storage

| Aspect | Implementation | Latency Impact | Severity |
|--------|---------------|----------------|----------|
| KV Store | `react-native-mmkv` v2.12.2 (encrypted) | Low | Fast, synchronous |
| MMKV Usage | Not used for API response caching | Medium | Missed opportunity for offline-first |
| State | Zustand (token, user, etc. only) | Medium | No query response caching |

**Issue:** MMKV is available and fast (synchronous) but **not used for API response caching**. Every app launch refetches all data from the network. No offline-first capability for chat or match feed.

**Recommendation:** Cache API responses in MMKV with TTL. Serve from MMKV first, then refetch in background (stale-while-revalidate pattern).

---

### 1.5 Image Loading

| Aspect | Implementation | Latency Impact | Severity |
|--------|---------------|----------------|----------|
| Image Component | `react-native` `Image` | **High** | No caching, no progressive loading |
| Image Library | `react-native-image-picker` ^7.1.2 (upload only) | N/A | Upload only |
| Fast Image | **NOT installed** | **High** | No disk cache, no prefetch |
| Image Prefetch | `Image.prefetch()` for next 2 cards in DiscoverScreen | Low | Only prefetches 2 cards |
| Image Compression | 1080px max, JPEG quality 82 | Medium | Reduces upload size/latency |
| Media URL Resolution | `mediaSource.ts` adds auth header | Low | Adds auth to media requests |

**Issue:** No `react-native-fast-image` or equivalent. All images are fetched from network every time, no disk cache, no progressive loading. Chat bubbles, profile photos, and feed images all hit the network on every render.

**Recommendation:** Add `react-native-fast-image` with disk cache and memory cache. Implement image prefetch for profile photos in feed and conversation bubbles.

---

### 1.5 Bundle & Startup

| Aspect | Configuration | Impact |
|--------|---------------|----------|
| Metro Config | Default, minimal configuration | Medium |
| Hermes | Not explicitly configured | Medium |
| Bundle Splitting | Not configured | Medium |
| Hermes Bytecode | Not enabled | Medium |

**Issue:** Metro config is minimal — no `maxWorkers`, no `minifierConfig` optimizations, no cache settings. All JavaScript bundled together.

**Recommendation:** Add `maxWorkers`, `minifierConfig` for production, enable Hermes bytecode caching.

---

### 1.6 Mobile Performance Summary

| Metric | Est. Value | Severity |
|--------|------------|----------|
| App Cold Start | 2–4 seconds | High |
| Initial Feed Load | 2–5 seconds | High |
| Image Load (per image) | 1–3 seconds | High |
| App Resume Refetch | 1–2 seconds | Medium |
| Offline Support | None | High |

---

## 3. BACKEND LAYER (NestJS 10.x)

### 3.1 Server Configuration

| Aspect | Configuration | Latency Impact | Severity |
|--------|---------------|----------------|----------|
| Node.js Version | 20.x | Low | Modern, good performance |
| NestJS Version | ^10.4.0 | Low | Current |
| TypeORM | ^0.3.20 | Medium | No read replica support |
| HTTP Server | Express (via `@nestjs/platform-express`) | Low | Standard |
| Compression | **None configured** | Medium | No gzip/brotli compression |
| Request Timeout | Not configured globally | Medium | Hanging requests block event loop |
| Helmet | Configured | Low | Security headers |

**Issue:** No compression middleware (`compression` package not installed). All JSON responses (feed lists, conversations, matches) are sent uncompressed, wasting bandwidth on mobile networks.

**Recommendation:** Add `compression()` middleware with gzip/brotli.

---

### 3.2 Database Layer

| Aspect | Configuration | Latency Impact | Severity |
|--------|---------------|----------------|----------|
| Database | PostgreSQL via `pg` ^8.12.0 | Low | Good driver |
| Connection Pooling | TypeORM default: `max: 20` | Medium | May exhaust under load |
| Connection Timeout | 30000ms | Medium | Long wait if pool exhausted |
| Idle Timeout | 30000ms | Medium | Keeps idle connections open |
| Read Replicas | **None configured** | **High** | All reads hit primary |
| Query Result Caching | **None** | **High** | Every API call hits DB |
| Index Usage | Unknown (no query analysis) | Medium | Potential N+1 queries |
| Pagination | Limit/offset used | Medium | Keyset pagination better for deep pages |

**Issue:** No read replica. All reads (including read-heavy endpoints like `getFeed`, `getMessages`, `getConversations`) hit the primary database.

**Recommendation:** Add read replica for read-heavy queries (profiles, conversations, messages).

---

### 2.3 Caching Layer

| Aspect | Implementation | Latency Impact | Severity |
|--------|---------------|----------------|----------|
| Cache Library | `ioredis` ^5.11.1 | Low | Good choice |
| Cache Strategy | Lazy connect, `maxRetriesPerRequest: 2` | Low | Good graceful degradation |
| Connect Timeout | 5000ms | Medium | Slow failure on Redis down |
| Cache Usage | **Not used for API responses** | **High** | Every API call hits DB |
| Cache Invalidation | Not implemented | Medium | Stale data risk |

**Issue:** Redis is available and used for the **outbox** machinery, but **not used for API response caching**. Every API call hits PostgreSQL.

**Recommendation:** Add Redis caching for read-heavy endpoints (`getProfileViewers`, `getMessages`, `getConversations`, `getFeed`) with 30–60s TTL.

---

### 2.4 Query Performance

| Aspect | Status | Latency Impact | Severity |
|--------|----------|----------------|----------|
| Index Usage | Entity-level indexes exist | Medium | Verified, but no query analysis |
| Selective Column Loading | Not verified | Medium | Potential over-fetching |
| Pagination | Limit/offset used | Medium | Keyset pagination better for deep pages |
| Eager Loading | Not verified | Medium | Potential N+1 queries |

**Issue:** No query analysis or slow query logging in production. Potential N+1 queries in nested relationships (user → profile → photos).

**Recommendation:** Add query logging in development, use `select` to limit columns, use eager loading strategically.

---

### 2.5 WebSocket Layer (Socket.io)

| Aspect | Configuration | Latency Impact | Severity |
|--------|---------------|----------------|----------|
| Library | socket.io-client ^4.8.3 | Low | Good |
| Namespace | `/chat` | Low | Good |
| Authentication | JWT token in handshake | Low | One-time cost |
| Reconnection | socket.io-client default | Medium | ~1-second reconnect delay |
| Broadcast | `sendToUser()` maps userId → socketIds | Low | Efficient |
| Broadcast Latency | ~50–150ms | Low | Fast within same instance |

**Issue:** No Redis adapter for multi-instance deployments. Socket.io clients connected to different server instances **cannot** message each other via socket events.

**Recommendation:** Add `@nestjs/platform-socket.io` with Redis adapter for multi-instance deployments.

---

### 2.6 Backend Performance Summary

| Metric | Est. Value | Severity |
|--------|------------|----------|
| API Response (cached) | 10–50ms | Low |
| API Response (uncached) | 100–500ms | Medium |
| Database Query (simple) | 20–100ms | Low |
| Database Query (complex join) | 200–1000ms | High |
| Socket.io Event (same instance) | 10–50ms | Low |
| Socket.io Event (cross-instance) | N/A — not possible | High |
| Cold Start | 2–5 seconds | High |

---

## 3. ADMIN WEB LAYER (Next.js 14)

### 3.1 Data Fetching

| Aspect | Implementation | Latency Impact | Severity |
|--------|---------------|----------------|----------|
| HTTP Client | `fetch` via `apiClient` | Medium | No request dedupe |
| Data Fetching | `useEffect` + `api.get()` | **High** | Every navigation refetches |
| Caching | **None** | **High** | Every navigation refetches |
| Prefetching | None | High | No link prefetching |
| Error Handling | `apiClient` wraps errors | Low | Good error handling |

**Issue:** No SWR or React Query. Every page navigation triggers fresh API calls. No client-side caching.

**Recommendation:** Add SWR or TanStack Query for automatic caching, revalidation, and deduplication.

---

### 3.2 Next.js Configuration

| Aspect | Configuration | Latency Impact | Severity |
|--------|---------------|----------------|----------|
| Next.js Version | 14.2.15 | Low | Good |
| Image Optimization | `next/image` **not used** | Medium | No automatic image optimization |
| SSR | Pages use `useEffect` + `api.get()` | High | Client-side fetching only |
| ISR | Not used | Medium | All pages rendered on demand |
| Bundle Analysis | No `webpack-bundle-analyzer` | Medium | Unknown bundle size |

**Issue:** No `next/image` usage. All images served as-is without optimization or lazy loading.

**Recommendation:** Use `next/image` with `next/image` loader for automatic optimization.

---

### 3.3 Admin Web Performance Summary

| Metric | Est. Value | Severity |
|--------|------------|----------|
| Page Load (initial) | 2–4 seconds | High |
| Page Navigation | 1–3 seconds | Medium |
| API Response | 200–800ms | Medium |
| Data Load | 1–3 seconds | Medium |

---

## 4. CROSS-LAYER DATA FLOW

### 4.1 Full Request Flow (Mobile → Backend → Database → Response)

| Step | Component | Est. Time | Cumulative |
|------|-----------|-----------|------------|
| 1 | Mobile: App → API Client | 10–50ms | 10–50ms |
| 2 | Mobile: DNS + TCP + TLS handshake | 100–500ms | 110–550ms |
| 3 | Backend: HTTP receive + middleware | 5–20ms | 115–570ms |
| 4 | Backend: Authentication (JWT verify) | 5–20ms | 120–590ms |
| 5 | Backend: Database query | 50–500ms | 170–1090ms |
| 6 | Backend: Response serialization | 5–20ms | 175–1110ms |
| 7 | Backend → Mobile: TCP response | 50–200ms | 225–1310ms |
| 8 | Mobile: Response parsing | 10–50ms | 235–1360ms |
| **Total** | | **235–1360ms** | |

### 4.2 Real-time Flow (Mobile A sends → Mobile B receives)

| Step | Component | Est. Time | Cumulative |
|------|-----------|-----------|------------|
| 1 | Mobile A: Emit socket event | 10–50ms | 10–50ms |
| 2 | Backend: Process event | 10–50ms | 20–100ms |
| 3 | Backend: Emit to target socket | 5–20ms | 25–120ms |
| 4 | Backend → Mobile B: Socket push | 20–100ms | 45–220ms |
| 5 | Mobile B: Receive + render | 20–100ms | 65–320ms |
| **Total** | | **65–320ms** | |

### 4.3 Admin Web Flow

| Step | Component | Est. Time | Cumulative |
|------|-----------|-----------|------------|
| 1 | Admin Web: API call | 10–50ms | 10–50ms |
| 2 | Admin Web: DNS + TCP + TLS | 100–500ms | 110–550ms |
| 3 | Backend: Process request | 50–500ms | 160–1050ms |
| 4 | Backend → Admin Web: Response | 50–200ms | 210–1250ms |
| 5 | Admin Web: Parse + Render | 50–200ms | 260–1450ms |
| **Total** | | **260–1450ms** | |

---

## 5. BOTTLENECK SUMMARY

| # | Bottleneck | Layer | Severity | Fix Effort | Impact |
|---|-----------|-------|----------|------------|--------|
| 1 | No API response caching (all layers) | All | **High** | Medium | High |
| 2 | No image optimization (mobile + admin-web) | Mobile + Admin | **High** | Medium | High |
| 3 | No read replica (backend) | Backend | **High** | High | High |
| 4 | No compression (backend) | Backend | Medium | Low | Medium |
| 5 | No request dedupe (mobile) | Mobile | Medium | Low | Medium |
| 6 | No React Query/SWR (admin-web) | Admin | **High** | Medium | High |
| | No native image component (mobile) | Mobile | **High** | Medium | High |
| | No bundle optimization | Mobile | Medium | Medium | Medium |
| | No Redis caching for API responses | Backend | High | Medium | High |

---

## 6. RECOMMENDED ACTION PLAN

### Phase 1 (Quick Wins — 1 week)

| # | Task | Layer | Effort | Impact |
|---|------|-------|--------|--------|
| 1 | Add response compression (gzip/brotli) | Backend | 1 day | Medium |
| 2 | Add request dedupe (mobile axios) | Mobile | 1 day | Medium |
| 3 | Add `staleTime` to React Query (mobile) | Mobile | 0.5 day | Medium |
| 4 | Add SWR/React Query (admin-web) | Admin Web | 2 days | High |
| 5 | Add `next/image` (admin-web) | Admin Web | 1 day | Medium |
| 6 | Add Redis caching for read-heavy endpoints | Backend | 2 days | High |

### Phase 2 (Medium — 2 weeks)

| # | Task | Layer | Effort | Impact |
|---|------|-------|--------|--------|
| 7 | Add read replica for read-heavy queries | Backend | 3 days | High |
| 8 | Add rate limiting on profile views | Backend | 2 days | Medium |
| 9 | Add `react-native-fast-image` | Mobile | 2 days | High |
| 10 | Add `next/image` optimization | Admin Web | 1 day | Medium |
| 11 | Bundle analysis & optimization | Mobile + Admin | 3 days | Medium |

### Phase 3 (Longer-term — 1 month)

| # | Task | Layer | Effort | Impact |
|---|------|-------|--------|--------|
| 12 | Add Socket.io Redis adapter | Backend | 3 days | High |
| 13 | Add CDN for static assets | All | 2 days | Medium |
| 14 | Implement edge caching | All | 3 days | High |
| | Implement GraphQL or tRPC | All | 2 weeks | High |

---

## 7. IMMEDIATE NEXT STEPS

1. **Backend:** Add response compression (`compression` middleware) — 1 day
2. **Backend:** Add Redis caching for `getProfileViewers`, `getMessages`, `getConversations` — 2 days
3. **Mobile:** Add `react-native-fast-image` for image caching — 2 days
4. **Mobile:** Add `staleTime: 30000` to `useMessages` and `useMatchFeed` — 0.5 day
5. **Admin-web:** Add SWR for data fetching — 2 days
6. **Admin-web:** Add `next/image` for image optimization — 1 day

**Total estimated effort: 2 weeks for critical fixes**

---
