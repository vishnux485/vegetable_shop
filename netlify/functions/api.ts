import serverless from 'serverless-http';
import { createApiApp } from '../../server/app';

const app = createApiApp();

const serverlessHandler = serverless(app, {
  binary: ['image/*', 'application/pdf'],
});

const normalizeEventPath = (rawPath: string | undefined): string => {
  let p = rawPath || '/';
  if (p.startsWith('/.netlify/functions/api')) {
    p = p.slice('/.netlify/functions/api'.length) || '/';
  }
  if (!p.startsWith('/api/') && p !== '/api') {
    p = `/api${p.startsWith('/') ? '' : '/'}${p}`;
  }
  return p;
};

export const handler = async (
  event: Record<string, unknown> & { path?: string; rawUrl?: string },
  context: Record<string, unknown>
) => {
  const normalizedPath = normalizeEventPath(event.path);
  return serverlessHandler({ ...event, path: normalizedPath }, context);
};
