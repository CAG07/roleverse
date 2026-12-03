/** @type {import('next').NextConfig} */

// Browser security headers for every response. There's no script-source
// policy: that needs per-request nonces in Next.js. Keep the referrer policy
// sending the origin (YouTube embeds refuse to play without it) and keep the
// microphone allowed for this site (VoiceStatus asks for it).
const securityHeaders = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), geolocation=(), microphone=(self)' },
];

const nextConfig = {
  // Native PDF page rendering for module map reading (lib/rag/pdf-pages.ts).
  // Bundling can't place its prebuilt .node binary, so load it with Node's require.
  serverExternalPackages: ['@napi-rs/canvas'],
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

module.exports = nextConfig;
