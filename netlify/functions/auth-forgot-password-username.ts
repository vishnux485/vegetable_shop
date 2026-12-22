import { handleForgotPasswordUsername } from '../../server/usernameAuth';

interface NetlifyContext {
  ip?: string;
}

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function getClientIp(req: Request, context?: NetlifyContext): string {
  return (
    context?.ip ||
    req.headers.get('x-nf-client-connection-ip')?.trim() ||
    req.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
    'unknown'
  );
}

export default async function handler(req: Request, context?: NetlifyContext): Promise<Response> {
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed. Use POST.', code: 'METHOD_NOT_ALLOWED' });
  }
  let parsedBody: unknown;
  try {
    parsedBody = await req.json();
  } catch {
    return jsonResponse(400, { error: 'Invalid JSON request body.', code: 'INVALID_JSON' });
  }
  const result = await handleForgotPasswordUsername(parsedBody, getClientIp(req, context));
  return jsonResponse(result.status, result.body);
}

export const config = {
  path: '/api/auth/forgot-password-username',
};
