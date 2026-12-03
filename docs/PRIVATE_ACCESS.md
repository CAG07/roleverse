# Private Access

Every AI call is billed to the deployment's own API keys, so RoleVerse lets in only the accounts you list. This page covers the setup and how to add or remove a player.

## How it works

- **`ALLOWED_EMAILS`** is a comma-separated list of the emails allowed in. The app checks it on every request. Anyone signed in with another email is sent to the Access Restricted page, and `/api` routes refuse them.
- **If `ALLOWED_EMAILS` is missing in production, nobody gets in.** A missing setting never opens the app to everyone.
- **Supabase's Before User Created hook** can call the app's `/api/auth/before-user-created` route, which refuses sign-ups from emails that aren't on the list, so those people never get a Supabase account.
- **Daily limits** cap each player's AI use. See [ARCHITECTURE.md](ARCHITECTURE.md#access-and-usage-limits) for where they're set.

## Setup

1. In your hosting provider's environment variables, set `ALLOWED_EMAILS`, then redeploy.
2. In Supabase, go to **Authentication → Hooks → Before User Created**. Choose HTTPS, set the URL to `https://<your app's domain>/api/auth/before-user-created`, and generate a secret.
3. Add that secret as the `SUPABASE_AUTH_HOOK_SECRET` environment variable and redeploy, then enable the hook. The route refuses every new sign-up until the secret is set. Existing accounts aren't affected, because the hook only runs when an account is created.

## Adding a player

1. Add their email to `ALLOWED_EMAILS`.
2. Redeploy, since environment variable changes apply only to new deployments.
3. They sign in, and Supabase creates their account.

## Removing a player

1. Remove their email from `ALLOWED_EMAILS` and redeploy. The app turns them away on their next request.
2. Delete their user in Supabase (**Authentication → Users**). The hook only stops new accounts, so an existing account still works with Supabase directly until it's deleted. Deleting it also deletes their data.

## Checking it works

- In a private window, sign in with an account that isn't on the list. Sign-in should fail, and no new user should appear in Supabase.
- Sign in with an account that is on the list. The dashboard should load.
