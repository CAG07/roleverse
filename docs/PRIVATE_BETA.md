# Private Beta Access

RoleVerse is invite-only. This page covers the settings that keep it that way and how to add or remove a player. The code side is described in [ARCHITECTURE.md](ARCHITECTURE.md#access-and-usage-limits).

## How access works

1. **Google is the only sign-in method.** Supabase Auth has Email, Phone and Anonymous sign-ins turned off.
2. **The app checks every request against `ALLOWED_EMAILS`.** Anyone else who signs in with Google lands on `/unauthorized`, and every `/api` route returns 403 to them.
3. **If `ALLOWED_EMAILS` is missing in production, nobody gets in**, the owner included. That is deliberate: a missing setting must never open the app to everyone.
4. **Per-user daily limits** cap how much each player can spend on AI calls. See the table in ARCHITECTURE.md.

Google cannot do the gating on its own. Google's sign-in screen settings (Testing mode, test users) don't restrict apps that only ask for basic sign-in info, which is all RoleVerse asks for.

## One-time setup checklist

- [ ] **Vercel → Settings → Environment Variables:** add `ALLOWED_EMAILS` as a comma-separated list of invited Google emails, for **Production** and **Preview** (preview builds also run in production mode, so they deny everyone without it). Redeploy.
- [ ] **Vercel → Settings → Deployment Protection:** turn on Vercel Authentication (Standard Protection) so preview URLs are not public.
- [ ] **Supabase → Authentication → Sign In / Providers:** confirm Google is the only enabled provider (Email, Phone and Anonymous off).
- [ ] **Supabase → Authentication → Users:** delete any account that isn't the owner or an invited player. Their campaigns and data are deleted with them.
- [ ] **Anthropic Console → Limits:** set a monthly spend limit on the API key as the final cost backstop.

## Adding a player

1. Add their Google email to `ALLOWED_EMAILS` in Vercel (Production and Preview).
2. Redeploy. Environment variable changes only apply to new deployments.
3. They sign in with that Google account.

## Removing a player

1. Remove their email from `ALLOWED_EMAILS` and redeploy. They are locked out of the app on their next request.
2. Delete their user in Supabase → Authentication → Users so their account and data are gone too.

## Checking it works

- Sign in with a Google account that is not on the list, in a private window. You should land on `/unauthorized`.
- While signed in with that account, a request to any `/api` route returns 403.
- Sign in with an invited account. The dashboard loads and chat works.
- Hit a daily limit (for example, generate characters until refused). The app shows a message naming the limit and saying it resets at midnight UTC.

## Not used

- **Cloudflare Access in front of Vercel** was considered and decided against. It would make the site unreachable rather than showing a sign-in page, but the app-level allowlist covers the actual risk at this size.
- **A Supabase "Before User Created" hook** could stop strangers' accounts from being created at all. Today a stranger who signs in gets an empty account that the app refuses, with no access to any AI route. Worth adding only if stray accounts become a nuisance.
