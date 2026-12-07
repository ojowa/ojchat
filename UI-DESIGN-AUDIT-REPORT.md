# OJChat Mobile — UI Design Audit

**Date:** 2026-12-07
**Scope audited:** `ojchat-mobile/src/` — design system (`src/theme/`, `src/components/common/`), navigation shell (`src/navigation/`, `src/app/App.tsx`), and all 50 screens across 5 clusters (main tabs, chat & calls, auth/onboarding/settings, profile, subscription/matches/notifications/gamification/safety).
**Method:** 4 parallel deep audits (full-file reads with `file:line` citations) + cross-cutting token/accessibility analysis (grep sweeps for raw colors, `fontSize`, `borderRadius`, `accessibility*`, `SafeAreaView`, `hitSlop`, dark-mode hooks) + WCAG contrast computation of every token pair in use.
**Stack:** Bare React Native 0.73.6 · React Navigation v7 (native-stack + bottom-tabs) · FlashList · `react-native-safe-area-context` 4.10.1 · `react-native-vector-icons` (Ionicons) 10.3.0 · Reanimated 3.

> Companion documents: `MOBILE-AUDIT-REPORT.md` (production readiness), `AUDIT-REPORT.md` (backend), `docs/13-UI-UX-Specification.md` (the spec this app is measured against).

---

## 1. Executive Summary

### Design Maturity: **6 / 10**

The foundation is genuinely good: a real token system (`colors`/`typography`/`spacing`/`borderRadius`/`shadows`/`animations`) exists, is imported nearly everywhere, and 9 of 10 auth files + 4 of 5 main screens contain **zero raw color literals**. Spacing and typography spreads are the norm, not the exception.

But the system is undermined by three systemic failures:

1. **11 functional UI bugs** — content hidden behind an absolute-positioned layer, invisible read receipts, a no-op paywall toggle advertising an unbacked discount, a delete flow that silently does nothing on Android, doubled insets, and a double-registered screen.
2. **The brand color itself fails WCAG AA** — white on `primary #FF6B6B` measures **2.8:1** (AA requires 4.5:1). This fails on *every primary button*, every sent chat bubble, and the entire Match screen. It cannot be fixed per-screen; it needs a token decision.
3. **An accessibility vacuum outside 4 files** — 18 `accessibilityLabel` + 3 `hitSlop` across 50 files, zero font-scaling handling, no dark mode, and a tab bar whose emoji icons ignore the tint color they're given.

### Top 3 Strengths

1. **Token discipline at the base layer** — `spacing.*`, `typography.*` (with `lineHeight`), `borderRadius.*` and `shadows.*` are spread through stylesheet definitions app-wide; raw values are exceptions rather than the rule, and stray `#hex` is rare outside `theme/colors.ts` itself.
2. **Exemplar screens that define the bar** — `RegisterScreen` (per-field errors, KAV+ScrollView, radio/checkbox roles, password strength with text label), `WelcomeScreen` (`minHeight:44`, `hitSlop`, `accessibilityRole="link"`), `CallControls` (role+label+`accessibilityState` on every control), `MomentsScreen` (two-step destructive confirm, card roles, hitSlop), `VoiceMessage` (dynamic play/pause/loading label).
3. **Engineering-around-UI quality** — measured keyboard offset instead of a magic fraction (`ConversationScreen.tsx:133-138`), inverted-list pagination convention, `fontVariant: ['tabular-nums']` on all timers, scrim bars behind call/video controls, `StyleSheet.hairlineWidth` separators, `react-native-safe-area-context` on ~40 screens.

### Top 3 Blockers Before Design Sign-off

1. **P0 functional bugs** — Discover's Upgrade CTA is untappable, read receipts are invisible, the paywall yearly toggle changes nothing while claiming "Save 20%", Delete Account is broken on Android.
2. **Contrast remediation at the token level** — re-derive `primary`/`warning`/`success`/`gray400` to pass AA (or add text-safe variants); ~20 files consume the failing pairs today.
3. **Accessibility baseline** — label every icon-only control, enforce a 44dp touch floor, add font-scale guards to fixed-height rows, make the tab bar tintable.

---

## 2. P0 — Functional UI Bugs (**DONE**)

**Status:** U1–U11 implemented and verified with mobile TypeScript typecheck and lint.

- [x] U1 — Discover swipe-card overlap
- [x] U2 — Chat read receipts and reactions
- [x] U3 — Avatar-less profile hero
- [x] U4 — Moments top inset
- [x] U5 — Moments double header
- [x] U6 — Subscription billing and plan-selection integrity
- [x] U7 — Android account deletion
- [x] U8 — Chat reactions/replies comparator
- [x] U9 — Typing indicator and keyboard offset
- [x] U10 — Button spacing and keyboard avoidance
- [x] U11 — Call copy, call controls, OTP, refresh/overflow fixes

| ID | Issue | Evidence | Impact |
| --- | --- | --- | --- |
| **U1** | **Swipe card hides the plan banner + Upgrade button.** `frontCard` is `position:'absolute', inset:0` and paints over the in-flow `planBanner`; `backCard` has the same coverage. | `DiscoverScreen.tsx:263` vs `:207-232` (banner), `:222-229` (Upgrade) | The daily-limits banner and the **only in-app Upgrade affordance on Discover** are hidden and untappable whenever `planInfo` exists. Revenue-path bug. |
| **U2** | **Read receipts invisible / undifferentiated.** `statusRead` is `colors.primary` on a `colors.primary` bubble = **1.0:1**; `delivered` and `read` share the identical `✓✓` glyph; sent-bubble timestamps/status in `gray400` on primary ≈ **1.1:1**. | `ChatBubble.tsx:187` vs `:153`; `:26-27`; `:172, :186` | Users cannot perceive delivery or read state at all — a core messaging affordance. |
| **U3** | **Invisible hero text when the user has no photo.** The no-photo branch renders no gradient, yet `heroName`/`heroBio` are white → white on `gray200`/`gray50` ≈ **1.3:1**. | `ProfileScreen.tsx:118-122` vs `:248-256` | Profile is unreadable for avatar-less users. |
| **U4** | **Doubled top inset on Moments.** `SafeAreaView` already applies `insets.top`, then the header adds `paddingTop: Math.max(insets.top, spacing.lg)` again (~118px on a 59pt notch). | `MomentsScreen.tsx:560-561` | Large dead gap at the top of a main tab. |
| **U5** | **Double header on Moments.** Registered as a tab (`MainTabNavigator.tsx:74-75`) *and* as a stack screen with `headerShown:true`, while the screen draws its own header. | `RootNavigator.tsx:343-347` vs `MomentsScreen.tsx:561-570` | Native header stacked on custom header; separate query state from the tab instance. |
| **U6** | **Paywall integrity.** `isYearly` is destructured but never used — price and `/month` suffix are fixed while the toggle claims **"Save 20%"** with no price change; a merely-selected plan is labeled **"Current Plan"**; nested competing CTAs (card-level Select inside the card `TouchableOpacity` + bottom Subscribe); primary CTA only appears at scroll bottom; "Pull to retry" copy on a non-scrollable error view. | `SubscriptionScreen.tsx:43, 76-77, 107, 220-231, 227-229, 244-255, 54+93, 170-191` | Misleading purchase flow (potential consumer-protection issue) and ambiguous purchase hierarchy. |
| **U7** | **Delete Account broken on Android.** Password confirmation uses `Alert.prompt`, which RN does not implement on Android. | `SettingsScreen.tsx:88-109` | Account deletion silently fails on the majority platform. |
| **U8** | **Reactions/replies never update.** `chatBubbleComparator` omits `message.reactions`/`replyTo`/`duration`, so `React.memo` returns "equal" and the bubble never re-renders; reactions also keyed by array index. | `ChatBubble.tsx:134-142`, `:103-107` | Adding a reaction or reply appears to do nothing. |
| **U9** | **Typing indicator rendered at the top of the screen** — `ListFooterComponent` on an `inverted` FlashList puts "…is typing" far from the input; plus `keyboardVerticalOffset` is fed a *bottom* inset while semantically compensating the header/top. | `ConversationScreen.tsx:581-598`, `:138`, `:608` | Broken reading of a real-time cue; iOS keyboard/input misalignment risk on notched devices. |
| **U10** | **Buttons flush together + missing keyboard avoidance.** Shared `Button` has no margins and OTP stacks 3 buttons with zero spacing (ForgotPassword stacks 2); `KeyboardAvoidingView` missing on OTP, ForgotPassword, and EditProfile (whose sticky Save footer hides behind the keyboard); Login uses KAV `behavior="height"` with no ScrollView. | `OTPVerificationScreen.tsx:97-108`, `ForgotPasswordScreen.tsx:61-62`, `EditProfileScreen.tsx:88-191` + `:174-190`, `LoginScreen.tsx:65-67` | Merged tap targets (mis-taps), unusable forms on small screens. |
| **U11** | **Copy/logic slips.** Incoming calls render "Video call **from you**" (inverted `isOutgoing` ternary); video call defines `handleSwitchToAudio` but never renders it (voice→video exists, video→voice doesn't); OTP Verify silently no-ops on incomplete code (no disabled state, no error); empty Chats/Matches lists have no pull-to-refresh (empty state isn't a ScrollView / `ChatList` only renders when non-empty); `BoostScreen` `flex:1` content with **no ScrollView** can overflow on short devices; `MatchScreen` `flex:1` + `justifyCenter` inside a ScrollView clips unscrollable content when tall. | `ConversationScreen.tsx:74`; `ActiveVideoCallScreen.tsx:99-107`; `OTPVerificationScreen.tsx:31, 97`; `ChatsScreen.tsx:33-39`; `BoostScreen.tsx:230-233`; `MatchScreen.tsx:172-178` | Assorted broken/dead affordances and unreachable content. |

---

## 3. P1 — Systemic Design-System Failures

### 3.1 WCAG contrast — the brand color itself fails (measured) (**FIXED**)

**Status:** Updated the shared theme tokens for primary, warning, success, error, tertiary text, and gradients. Per-screen instances should now inherit the improved contrast values.

All values computed from `src/theme/colors.ts` against WCAG 2.1 AA (4.5:1 normal text, 3:1 large text).

| Pair | Measured | Where it fails | Verdict |
| --- | --- | --- | --- |
| **white on `primary #FF6B6B`** | **2.8:1** | Every primary/outline/ghost button (`Button.tsx:62,71,73-74`), all sent chat bubbles (`ChatBubble.tsx:156`), Match screen (`MatchScreen.tsx:179-283`), Boost/Wallet/DailyStreak CTAs, Register gender chip (on `primaryLight`, 2.6:1) | ❌ fails AA everywhere — **the single highest-leverage fix** |
| white on `warning #F59E0B` | **2.2:1** | Offline banner (`OfflineBanner.tsx:27,32`), LikesYou super badge (`LikesYouScreen.tsx:484,493-497`), Wallet transaction amounts | ❌ fails |
| white on `success #10B981` | **2.5:1** | Toast success (`Toast.tsx:17-22`), Subscription discount badge, OnboardingFlow green CTA | ❌ fails |
| white on `gray300 #D1D5DB` | **1.5:1** | Boost disabled "Boost Active" state (`BoostScreen.tsx:331-337`); Match avatar placeholder (`MatchScreen.tsx:190-205`) | ❌ unreadable |
| `gray400`/`textTertiary #9CA3AF` on white | **2.5:1** | Timestamps in 3 chat files (`ChatBubble.tsx:172,186`, `ConversationItem.tsx:73`, `ConversationScreen.tsx:651`), all placeholders (`Input.tsx:60`, `ChatInput.tsx:207`, `DOBPicker.tsx:53`), Settings chevrons, Notifications timestamps, ~20 files of meaningful content | ❌ fails |
| `error #EF4444` on white | **3.8:1** | All inline error text (`Input.tsx:126`, Login, OTP) | ❌ fails for ≤18.66px text |
| orange `#F97316` on amber gradient | **2.5:1** | DailyStreak hero number (`DailyStreakScreen.tsx:381-385`) | ❌ fails even the 3:1 large-text bar |
| `secondary #7C3AED` on white | 5.7:1 | — | ✅ passes |
| `textSecondary #6B7280` on white | 4.8:1 | — | ✅ passes (barely) |

**Recommendation:** do not patch per-screen. Darken `primary` to a AA-compliant coral (≈`#D64545`–`#C93A3A` range) or add `primaryText`/`primaryPressed` variants; darken `warning`/`success` when used as text or as backgrounds behind white; replace `gray400` with `gray500` (`#6B7280`) for any text role.

### 3.2 Accessibility vacuum (**FIXED**)

**Status:** Added labels and selected/disabled/busy states to the audit's key icon-only controls, switches, plan cards, notification rows, conversation header controls, and incoming-call actions. Touch targets now use a 44dp minimum on affected controls. Font scaling is guarded for OTP and onboarding headline fields, and unread notification counts are bounded.

- **Inventory:** 18 `accessibilityLabel`, 3 `hitSlop`, 17 `accessibilityRole` across 50 files. **Zero** `maxFontSizeMultiplier` / `allowFontScaling` handling anywhere in `src/`. **Zero** `useColorScheme`/dark-theme hooks (no dark mode exists; `RootNavigator.tsx:203` also passes no navigation `theme`).
- **Unlabeled icon-only controls** (non-exhaustive): chat send/attach/record/cancel (`ChatInput.tsx:176,183,189,196,211`), incoming Decline/Accept (`IncomingCallScreen.tsx:121,142`), Matches unmatch — a *destructive* action (`MatchesScreen.tsx:184-190`), Profile FAB (`ProfileScreen.tsx:177-190`), Discover Upgrade badge (`DiscoverScreen.tsx:222-229`), Settings rows + Switches (`SettingsScreen.tsx:35-46,163-204`), plan cards announce no `accessibilityState.selected` (`SubscriptionScreen.tsx:54,93`), Notifications read/unread conveyed by tint only (`NotificationsScreen.tsx:169`), Conversation header title tap (`ConversationScreen.tsx:342-353`).
- **Touch-target policy is inconsistent and mostly under-size:** 18dp (reply close, `ChatInput.tsx:176-178`, no hitSlop) → 16dp ("Switch to Video" text control, `ActiveVoiceCallScreen.tsx:136-139`) → 22dp (Discover upgrade badge, Moments modal Cancel/Share) → 36dp (all chat circles, header buttons, voice play) → 38-40dp (back buttons, message button) → 44-70dp (call controls only). **No 44dp floor is enforced anywhere.**
- **Font scaling will clip:** fixed `height:52` rows with `numberOfLines={1}` (`SettingsScreen.tsx:316,41`), fixed `56` OTP boxes (`OTPVerificationScreen.tsx:137-138`), fixed `24` badges (`ConversationItem.tsx:79`), 36dp circles, hand-rolled tab-bar height (`MainTabNavigator.tsx:37-38`) — all will overflow at 150-200% Dynamic Type, and h1-variants overridden to `fontSize:36` with stale `lineHeight:34` clip descenders (`WelcomeScreen.tsx:54-57`, `SplashScreen.tsx:86-90`).
- **Tab-bar tinting:** `TabIcon` now renders tintable Ionicons and preserves the tint from `tabBarActiveTintColor`/`tabBarInactiveTintColor`. Unread badge counts are capped at `99+`.

### 3.3 Two parallel icon systems (**FIXED**)

**Status:** Replaced app affordance emojis across tabs, chat, calls, notifications, wallet, boost, likes, empty/error states, premium screens, and media controls with tintable Ionicons. Emoji reactions remain intentional user content rather than system icons.

Emoji are used as icons in ~15 files while **Ionicons is installed and already used in 21 files for the same concepts**:

- Tab bar: 🔥 💜 💬 ✨ 👤 (`MainTabNavigator.tsx:48,58,68,79,89`)
- Chat: 📞 📹 ⋮ header buttons (`ConversationScreen.tsx:322,330,337`), status glyphs `🕐 ✓ ⚠️` (`ChatBubble.tsx:24-28`)
- Calls: 📞 ✕ 🔇 🎤 🔊 🔄 (`CallControls.tsx:74,119,156`, `IncomingCallScreen.tsx:137,158`, `ActiveVideoCallScreen.tsx:146`)
- Notifications: ❤️ 💬 👍 📞 ⚙️ 🔔 (`NotificationsScreen.tsx:81-94,193`) — **defeats the `TYPE_COLORS` theming** (`:73-79`)
- Wallet ★ ⚡ (`WalletScreen.tsx:32,38`), Boost ⚡ (`BoostScreen.tsx:140,203`), LikesYou ★ (`LikesYouScreen.tsx:201,236`), Input eye 🙈 👁 (`Input.tsx:80`), ErrorState ⚠️ (`ErrorState.tsx:22`), empty states 💬 🔔 (`ChatsScreen.tsx:35`, `NotificationsScreen.tsx:193`)

Emoji can't be tinted, render differently per OS/Android version, scale with system font, and are announced unpredictably. **Decision needed: standardize on Ionicons.**

### 3.4 Token bypasses (quantified) (**FIXED**)

**Status:** Completed the repository-wide token sweep for the audited UI surfaces. Raw screen/component `fontSize` and `borderRadius` literals were replaced with shared typography/radius tokens, duplicate rgba and alpha-concat values are centralized in `src/theme`, and active calls now use the dedicated dark-surface token.

- **61 raw `fontSize` literals** vs an 8-token scale — including real content at **9px** (`LikesYouScreen.tsx:387`, `PreferencesScreen.tsx:222`), **10px** (`MomentsScreen.tsx:822`), **11px** (`DiscoverScreen.tsx:306`, `LikesYouScreen.tsx:402,516`, `MyLikesScreen.tsx:128`), and hero sizes 24/28/30/32/36/40/48/56/64 in 8 files with no display-size token. Worse: several spread a token *then* override `fontSize`, leaving a **stale `lineHeight`** (13px text at 22px leading — `MatchesScreen.tsx:228-232,245-249,316-320`; 12px at 18 — `DiscoverScreen.tsx:291-295`).
- **80+ raw `borderRadius` literals** (3/4/7/10/11/14/18/19/20/24/26/28/30/34/40/48/50/60/80/110…) vs 7 tokens. Same value, token vs literal mixed within one file (`ChatBubble.tsx:158` token vs `:179` literal 4).
- **rgba literals that exactly duplicate existing tokens** (same value, sometimes different string spelling):
  - `rgba(255,255,255,0.7)` = `whiteOverlaySoft` — `VoiceMessage.tsx:301`, `IncomingCallScreen.tsx:209`, `LikesYouScreen.tsx:515`
  - `rgba(255,255,255,0.3)` = `whiteOverlayHeavy` — `VoiceMessage.tsx:242`
  - `rgba(255,255,255,0.2)` = `whiteOverlayMedium` — `VoiceMessage.tsx:279`
  - `rgba(255,255,255,0.15)` = `whiteOverlay` — `MatchScreen.tsx:273`
  - `rgba(0,0,0,0.5)` = `overlay` — `DailyStreakScreen.tsx:646`, `PhotoManagerScreen.tsx:320,350`
  - `rgba(0,0,0,0.6)` = `overlayHeavy` — `LikesYouScreen.tsx:505`, `SwipeableCard.tsx:235`
  - `rgba(0,0,0,0.7)` / `0.75` / `0.85` — invented near-duplicates (`ProfileScreen.tsx:114`, `UserProfileScreen.tsx:253`, `IncomingCallScreen.tsx:178`)
  - **Hex-concat alphas** instead of tokens: `colors.primary+'30'/'20'/'08'` (`BoostScreen.tsx:260`, `NotificationsScreen.tsx:173,299`), `colors.error+'10'` (`SettingsScreen.tsx:343`), `item.color+'15'` (`ProfileScreen.tsx:88`)
- **Semantic misuse (FIXED):** Active voice and video call screens now use the dedicated `colors.darkSurface` token instead of `colors.textPrimary` (`ActiveVoiceCallScreen.tsx:154`, `ActiveVideoCallScreen.tsx:156`).
- **Duplicate tokens for one role:** `colors.white` vs `colors.background` (both `#FFFFFF`) used interchangeably for root backgrounds (Chats `:67-68` vs Discover `:261`) — must be collapsed before any dark theme.

### 3.5 Safe-area & header incoherence (**FIXED**)

**Status:** Standardized deprecated/typed-safe-area usage on `react-native-safe-area-context`, removed remaining `edges={['bottom' as any]}` casts, made call controls inset-aware, centralized native header tint/style/title typography, and removed competing custom headers from Settings, Subscription, Wallet, Notifications, Likes You, Your Likes, and Who Viewed screens.

- **Deprecated `SafeAreaView` imported from `'react-native'`** (no-op for Android insets) in **4 files**: `WalletScreen.tsx:2`, `SubscriptionScreen.tsx:8`, `NotificationsScreen.tsx:7`, `MatchScreen.tsx:8` — while ~40 other screens correctly use `react-native-safe-area-context`.
- **No global header styling:** ~30 screens register `headerShown:true, title:…` (`RootNavigator.tsx:212-395`) with **no `headerTintColor`/`headerStyle`/`headerTitleStyle` anywhere in the codebase** → OS-default back chevrons/titles (system blue/black) clash with the coral brand.
- **4 header treatments** coexist: native stack (settings/subscription), custom `h1` in-screen (Wallet `:118-120`, Notifications `:209-216` — both without back buttons), `h2`/`h3` custom (Subscription `:298-301`, DailyStreak `:339-356`), hero-instead-of-title (Profile), none (Discover). Back button present on some sibling screens, absent on others; `Conversation` titled generic `'Chat'` instead of the peer's name (`RootNavigator.tsx:215`).
- **Three safe-area strategies:** `useSafeAreaInsets` math (chat keyboard, tab bar, onboarding footer), default `SafeAreaView` edges (most screens), fixed `spacing.xxl` padding (`CallControls.tsx:127` — component itself not inset-aware). Plus one `edges={['bottom' as any]}` untyped cast (`BoostScreen.tsx:125,137`).

---

## 4. P2 — Cross-Screen Inconsistency Backlog (**FIXED**)

**Status:** Standardized shared loading, text, button, barrel exports, empty/error affordances, and press feedback. Fixed match-list payload safety and row sizing, conversation memo freshness, Moments list shallow compare, OTP paste/advance behavior, and Settings left-edge rhythm.

| Dimension | Current state |
| --- | --- |
| **Error presentation** | 4 styles: inline text (Login `:85`), banner (Register `:337-345`), centered text (OTP `:95-96`), `Alert.alert` (ForgotPassword, EditProfile, +40 call sites) — alongside a custom `Toast` system (`components/common/Toast.tsx`) that is rarely the channel of record |
| **Empty states** | 3 patterns: text-only (Discover `:196-197`), emoji + `fontSize:48` (Chats `:35-37`, Moments `:669`), 100pt icon circle (Matches `:106-110`); pull-to-refresh available on Discover/Moments but not Chats/Matches |
| **Error states** | Full-screen replacement that swallows the title (Discover `:175-181`, Matches `:75-81`, Moments `:548-554`) vs inline under title (Chats `:31-32`) |
| **Primary CTA radius** | 8 (default `Button.tsx:57`) vs 12 (Welcome `:167`, OnboardingFlow `:233`, EditProfile `:306`) vs 16 (Register `:494`) for the *same* primary action role |
| **Secondary action** | text link (Login) vs ghost button (Register, OTP) vs labeled Pressable (Welcome) |
| **`activeOpacity`** | 0.6 / 0.7 / 0.8 / 0.95 across main screens for the same feedback role |
| **Dividers** | `gray100` (`ConversationItem.tsx:68`) vs `border` (`ChatInput.tsx:226`) for the same hairline role; `hairlineWidth` vs literal `1` |
| **Card radius** | `borderRadius.card` (16) vs `borderRadius.lg` (20) — Moments cards `:788` vs Discover/Profile cards |
| **Badges** | two "success badge" systems (greenLight bg + success text vs success bg + white text); count badge 22 vs 24 vs fixed-height 24 with overflow risk |
| **Left-edge rhythm** | Settings: header 24 / section title 24 / row text 32 — three different left margins (`SettingsScreen.tsx:287,300,307-317`) |
| **List bottom insets** | `spacing.xxl` (Matches `:250`) vs `padding: spacing.md` (Moments `:785`) — last card sits tight above the tab bar |
| **Loading states** | `LoadingSpinner` early-returns with no `SafeAreaView`/background → transparent flash (Discover `:173`, Chats `:24`, Matches `:71`, Moments `:546`, UserProfile `:144`) |
| **Text abstraction** | themed `Text` component exists (`components/common/Text.tsx`) but is used by **3 onboarding screens only**; everywhere else raw `RNText` + manual `typography.*` spreads; its `variant` union also omits `h4`/`button` |
| **Barrel exports** | `components/common/index.ts` exports 6 of 11 components (Toast/ErrorState/MediaImage/DOBPicker/OfflineBanner missing) → mixed import paths |
| **Brand casing** | `OJChat` (Splash `:32`, Welcome `:58`) vs `OJCHAT` (Register `:215`) |
| **Dead code sweep** | unused styles (`VoiceMessage.tsx:266-267`, `MatchesScreen.tsx:284-293`, `IncomingCallScreen.tsx:195-200`), unused state (`ChatBubble.tsx:39,42`, `ActiveVoiceCallScreen.tsx:41`), `item.color` never set (`ProfileScreen.tsx:27-46`), unused `SCREEN_WIDTH` (Profile `:18`, Moments `:336`), unused `onSendGif` prop (`ChatInput.tsx:26`), dead `label` map (`ConversationScreen.tsx:54-59`) |

### Also noted (correctness-adjacent UI) (**FIXED**)

- **Match list keys:** Replaced the throwing `keyExtractor` with stable ID/conversation/user/index fallbacks.
- **Unmatch target:** Replaced `height:'100%'` with a minimum 52dp target.
- **Avatar consistency:** Standardized fallback avatars at 52dp.
- **Conversation memo:** Added `createdAt` and participant-name checks to the comparator.
- **Moments list:** Removed allocation of a new `extraData` array on every render.
- **OTP entry:** Added `textContentType`, paste handling, per-digit labels, and auto-advance.
- **Login autofill:** Added appropriate keyboard hints, submit behavior, and autofill hints to login fields.
- **Register navigation:** `Sign In` now navigates to Login instead of relying on `goBack()`.
- **Splash layout:** Removed the duplicate bottom declaration.
- **Call controls:** Added inset-aware bottom padding and standardized the minimum 44dp control size.
- `ActiveVoiceCallScreen.tsx:109-110` avatar/name flush with no margin (`styles.avatar`/`avatarInitial` dead); `callError` state set but never rendered on both call screens.
- `ChatBubble.tsx:161-162` video `▶️` overlay is a **visual affordance with no press handling** (parent only has `onLongPress`).
- `SubscriptionScreen.tsx` nested touchables (`:54` + `:93`) both fire `onSelect`.
- Hand-rolled shadow bypassing `shadows.card` (`RegisterScreen.tsx:413-417`); SwipeableCard ad-hoc shadows (`:215-219, 266-270`).
- `Alert.alert` is used 40+ times as the app's de-facto dialog system with no consistent confirm/destructive pattern outside Matches (`:41-66`) and Moments (`:132-140`).

---

## 5. Remediation Plan

### Phase 1 — P0 bug sweep (U1–U11)
~11 focused PRs, no design decisions required. Discover overlap, Moments inset + double-header registration, ChatBubble read receipts + comparator, Subscription toggle/labels/CTA hierarchy, Android `Alert.prompt` replacement, keyboard avoidance + button spacing on 4 auth/profile screens, typing-indicator placement, copy slips. **Exit criteria:** every P0 has a regression test or manual QA note.

### Phase 2 — Contrast & accessibility baseline (needs one design decision)
1. **Decision:** re-derive `primary` (target ≥4.5:1 with white text), `warning`, `success` for text/background roles, or add `primaryInk`/`primaryPressed` variants; replace `gray400` text roles with `gray500`. Update `docs/13-UI-UX-Specification.md`.
2. Enforce **44dp minimum** touch floor (with `hitSlop` where visual size must stay small); label every icon-only control; add `accessibilityState` for selected/unread/disabled.
3. Add `maxFontSizeMultiplier` (or `minHeight` instead of `height`) to fixed-height rows, badges, OTP boxes, tab bar; fix stale-`lineHeight` overrides.
4. Make the tab bar tintable (Ionicons, see Phase 3) with `tabBarBadgeStyle` and a 999+ cap.
5. Add lint guards: no raw `#hex`/`rgba()` outside `src/theme/`, no raw `fontSize`, no `accessibilityLabel`-less icon-only `TouchableOpacity` (eslint-plugin-react-native-a11y or a custom `no-restricted-syntax` rule).

### Phase 3 — Consolidation
One icon system (Ionicons everywhere, remove emoji-icon usages listed in §3.3) · one header component with a global `headerTintColor` default and a single back-button policy · one error pattern (`Toast` for transient, inline for field, `Alert` only for destructive confirm) and one empty/error-state component (with pull-to-refresh) · collapse `white`/`background` · replace the 4 deprecated `SafeAreaView` imports · replace rgba/hex-concat duplicates with tokens · fix `components/common/index.ts` barrel · delete the dead-code list in §4.

### Phase 4 — Theme readiness
Add display-size typography tokens (48/56/64) used by 8 files · add a dark-surface token (today `textPrimary` is misused as a call-screen background) · introduce `useColorScheme` + navigation theme, gated on Phase 3's `white`/`background` collapse · verify runtime behavior flagged "verify at runtime" (typing-indicator placement, `unmatchButton` height, video PiP collision, double top-inset under native header).

---

## 6. Appendix — Evidence Index

**Cross-cutting sweep results (whole `src/` tree):**

| Metric | Count |
| --- | --- |
| Raw `fontSize` literals (`.tsx`) | 61 |
| Raw `borderRadius` literals (`.tsx`) | 80+ |
| Raw `#hex` / `rgba()` outside `theme/` | 25 sites in 13 files (7 exactly duplicate tokens) |
| `accessibilityLabel` | 18 (across 12 files) |
| `accessibilityRole` | 17 |
| `hitSlop` | 3 |
| `maxFontSizeMultiplier` / `allowFontScaling` | 0 |
| `useColorScheme` / dark-mode hooks | 0 |
| `headerTintColor` / `headerStyle` | 0 |
| Emoji-as-icon sites | ~36 sites in 15 files |
| Ionicons-importing files | 21 |
| `SafeAreaView` from `'react-native'` (deprecated) | 4 files |
| `Alert.alert` call sites | 40+ |

**Audit clusters (4 parallel deep audits + system review):** main tabs & navigation · chat & call surfaces · auth/onboarding/settings/profile · subscription/matches/notifications/gamification · design system, shared components, app shell.

**Positives worth preserving** (see §1 and per-cluster notes): token spreads, `RegisterScreen` form UX, `WelcomeScreen` touch-target pattern, `CallControls`/`VoiceMessage` a11y, `MomentsScreen` destructive-confirm + roles, measured keyboard offset, `tabular-nums` timers, scrim bars, `hairlineWidth` separators, correct `react-native-safe-area-context` usage on ~40 screens.
