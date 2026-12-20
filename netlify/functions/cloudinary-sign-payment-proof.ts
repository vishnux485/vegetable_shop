import { handleCloudinarySignPaymentProof } from '../../server/cloudinary';

const MAX_BODY_BYTES = 4096;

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

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed. Use POST.', code: 'METHOD_NOT_ALLOWED' });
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

  const result = await handleCloudinarySignPaymentProof(
    req.headers.get('authorization'),
    parsedBody
  );
  return jsonResponse(result.status, result.body);
}

export const config = {
  path: '/api/cloudinary/sign-payment-proof',
};
