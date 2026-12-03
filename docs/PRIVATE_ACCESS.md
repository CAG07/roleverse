# Private Access

RoleVerse is invite-only. This page covers the settings that keep it that way and how to add or remove a player. The code side is described in [ARCHITECTURE.md](ARCHITECTURE.md#access-and-usage-limits).

## How access works

1. **Google is the only sign-in method.** Supabase Auth has Email, Phone and Anonymous sign-ins turned off.
2. **Supabase only creates accounts for emails on `ALLOWED_EMAILS`.** Its "Before User Created" hook calls the app's `/api/auth/before-user-created` route, which refuses any other email, so no account is ever made for it.
3. **The app also checks every request against `ALLOWED_EMAILS`.** An account whose email is no longer on the list lands on `/unauthorized`, and every `/api` route returns 403 to it.
4. **If `ALLOWED_EMAILS` is missing in production, nobody gets in**, the owner included. That is deliberate: a missing setting must never open the app to everyone.
5. **Per-user daily limits** cap how much each player can spend on AI calls. See the table in ARCHITECTURE.md.

Google cannot do the gating on its own. Google's sign-in screen settings (Testing mode, test users) don't restrict apps that only ask for basic sign-in info, which is all RoleVerse asks for.

## One-time setup checklist

- [ ] **Vercel → Settings → Environment Variables:** add `ALLOWED_EMAILS` as a comma-separated list of invited Google emails, for **Production** and **Preview** (preview builds also run in production mode, so they deny everyone without it). Redeploy.
- [ ] **Supabase → Authentication → Hooks → Before User Created:** choose HTTPS, set the URL to `https://<your app's domain>/api/auth/before-user-created`, and generate a secret. Copy the secret.
- [ ] **Vercel → Settings → Environment Variables:** add the secret as `SUPABASE_AUTH_HOOK_SECRET` (Production and Preview) and redeploy. Then enable the hook in Supabase. Until the variable is set, the route refuses every new sign-up; existing players are never affected, because the hook only runs when an account is created.
- [ ] **Vercel → Settings → Deployment Protection:** turn on Vercel Authentication (Standard Protection) so preview URLs are not public.
- [ ] **Supabase → Authentication → Sign In / Providers:** confirm Google is the only enabled provider (Email, Phone and Anonymous off).
- [ ] **Supabase → Authentication → Users:** delete any account that isn't the owner or an invited player. Their campaigns and data are deleted with them.
- [ ] **Anthropic Console → Limits:** set a monthly spend limit on the API key as the final cost backstop.

## Adding a player

1. Add their Google email to `ALLOWED_EMAILS` in Vercel (Production and Preview).
2. Redeploy. Environment variable changes only apply to new deployments.
3. They sign in with that Google account, and the hook lets Supabase create their account.

## Removing a player

1. Remove their email from `ALLOWED_EMAILS` and redeploy. They are locked out of the app on their next request.
2. Delete their user in Supabase → Authentication → Users. The hook only stops new accounts, so an existing account keeps working with Supabase until it's deleted. Deleting it removes their data too.

## Checking it works

- Sign in with a Google account that is not on the list, in a private window. Sign-in should fail, and no new user should appear in Supabase → Authentication → Users.
- Sign in with an invited account. The dashboard loads and chat works.
- Hit a daily limit (for example, generate characters until refused). The app shows a message naming the limit and saying it resets at midnight UTC.

## Not used

- **Cloudflare Access in front of Vercel** was considered and decided against. It would make the site unreachable rather than showing a sign-in page, but the app-level allowlist covers the actual risk at this size.
