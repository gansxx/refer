# Firestore Security Specification

## 1. Data Invariants
1. Every document under `/users/{userId}` and its subcollections (`/subscriptions/{subId}`, `/savedArticles/{articleId}`, `/readingEvents/{eventId}`) MUST strictly belong to `request.auth.uid == userId` with `request.auth.token.email_verified == true`.
2. Every subcollection write/read enforces the Master Gate by verifying the parent `/users/{userId}` document exists and belongs to `request.auth.uid`.
3. `ownerId` and `createdAt` are immortal (immutable after creation), and `createdAt` / `updatedAt` MUST match `request.time`.
4. All strings and arrays have explicit `.size()` bounds matching `firebase-blueprint.json`, and all path IDs satisfy `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, max 128 chars).
5. `readingEvents` are append-only immutable audit logs (no client updates allowed; delete allowed only by owner for clearing history).
6. No PII (email, phone, address) is exposed publicly; all reads are strictly owner-only.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Cross-User Read**: User B attempts `get` on `/users/userA/subscriptions/sub1`.
2. **Identity Spoofing on Create**: User A creates `/users/userA/subscriptions/sub2` with `ownerId: "userB"`.
3. **Unverified Email Write**: Authenticated user with `email_verified: false` creates `/users/userA`.
4. **Shadow / Ghost Field Injection**: User A creates `/users/userA` with extra field `isAdmin: true`.
5. **Immutable Field Tampering**: User A updates `/users/userA/subscriptions/sub1` changing `createdAt` or `ownerId`.
6. **Client-Forged Timestamp**: User A creates `/users/userA/readingEvents/ev1` with backdated `createdAt`.
7. **ID Poisoning**: User A writes to `/users/userA/subscriptions/bad$id..with.chars` or 200-char ID.
8. **Denial-of-Wallet String Overflow**: User A writes a 50KB `summary` to `/users/userA/savedArticles/art1`.
9. **Unbounded Array Overflow**: User A writes 25 items into `tags` array on `/users/userA/savedArticles/art1`.
10. **Array Element Type Poisoning**: User A writes `tags: [12345]` on `/users/userA/savedArticles/art1`.
11. **Orphan Subcollection Create**: User A writes `/users/userA/subscriptions/sub1` before `/users/userA` parent doc exists.
12. **Immutable Event Mutation**: User A attempts `update` on `/users/userA/readingEvents/ev1` to alter `weight`.
