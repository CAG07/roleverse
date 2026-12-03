import { NextResponse } from 'next/server';
import { safeRedirectPath } from '@/lib/security/safe-redirect';
import { createClient } from '@/lib/supabase/server';

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get('code');
  // Only a path on this site; "next=@evil.example" would otherwise send a
  // freshly signed-in user to another host.
  const next = safeRedirectPath(searchParams.get('next'));

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error) {
      const forwardedHost = request.headers.get('x-forwarded-host');
      const isDevelopment = process.env.NODE_ENV === 'development';
      if (!isDevelopment && forwardedHost) {
        return NextResponse.redirect(`https://${forwardedHost}${next}`);
      }
      return NextResponse.redirect(`${origin}${next}`);
    }

    // Log the actual error so we can see it in Vercel logs
    console.error('Auth code exchange failed:', error.message, error);
  }

  return NextResponse.redirect(`${origin}/auth/auth-code-error`);
}
