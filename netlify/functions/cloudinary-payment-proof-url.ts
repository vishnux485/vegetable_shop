import { handleCloudinaryPaymentProofUrl } from '../../server/cloudinary';

const MAX_BODY_BYTES = 2048;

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

  try {
    const result = await handleCloudinaryPaymentProofUrl(
      req.headers.get('authorization'),
      parsedBody
    );
    return jsonResponse(result.status, result.body);
  } catch (err) {
    console.error(
      '[Netlify:cloudinary-payment-proof-url] Unhandled error:',
      err instanceof Error ? err.message : 'Unexpected server error'
    );
    return jsonResponse(500, {
      error: 'Unable to retrieve secure payment proof URL right now. Please try again.',
      code: 'INTERNAL_SERVER_ERROR',
    });
  }
}

export const config = {
  path: '/api/cloudinary/payment-proof-url',
};
