import { handleCheckAdminUsernameAvailability } from '../../server/adminRegistration';

interface NetlifyContext {
  ip?: string;
}

const MAX_BODY_BYTES = 4 * 1024;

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
  if (context?.ip) return context.ip;
  const nfIp = req.headers.get('x-nf-client-connection-ip');
  if (nfIp) return nfIp.trim();
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return 'unknown';
}

export default async function handler(req: Request, context?: NetlifyContext): Promise<Response> {
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed. Use POST.', code: 'METHOD_NOT_ALLOWED' });
  }

  const contentType = req.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return jsonResponse(415, { error: 'Content-Type must be application/json.', code: 'UNSUPPORTED_MEDIA_TYPE' });
  }

  let parsedBody: unknown;
  try {
    const rawText = await req.text();
    if (rawText.length > MAX_BODY_BYTES) {
      return jsonResponse(413, { error: 'Request payload is too large.', code: 'PAYLOAD_TOO_LARGE' });
    }
    parsedBody = JSON.parse(rawText);
  } catch {
    return jsonResponse(400, { error: 'Invalid JSON request body.', code: 'INVALID_JSON' });
  }

  const result = await handleCheckAdminUsernameAvailability(parsedBody, getClientIp(req, context));
  return jsonResponse(result.status, result.body);
}

export const config = {
  path: '/api/admin/check-username',
};
