import { getCurrentUser } from '@/lib/auth';
import { isTerminalLifecycleStatus } from './permitLifecycle.js';

export const PERMIT_ROLES = ['ADMIN', 'PTWC', 'PA', 'AA', 'SC'];

const jsonError = (message, status) => Response.json(
  { success: false, message },
  { status, headers: { 'Cache-Control': 'no-store' } }
);

export function unauthorized() {
  return jsonError('Unauthorized', 401);
}

export function forbidden(message = 'You are not allowed to access this resource') {
  return jsonError(message, 403);
}

export function badRequest(message) {
  return jsonError(message, 400);
}

export function notFound(message = 'Resource not found') {
  return jsonError(message, 404);
}

export function conflict(message) {
  return jsonError(message, 409);
}

export function parseId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function validateCsrf(request) {
  const origin = request.headers.get('origin');
  const referer = request.headers.get('referer');
  const source = origin || referer;
  if (!source) return forbidden('A same-origin request origin is required');

  let sourceUrl;
  try {
    sourceUrl = new URL(source);
  } catch {
    return forbidden('Invalid request origin');
  }

  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0].trim();
  const forwardedProtocol = request.headers.get('x-forwarded-proto')?.split(',')[0].trim();
  const requestUrl = new URL(request.url);
  const expectedHost = forwardedHost || request.headers.get('host') || requestUrl.host;
  const expectedProtocol = forwardedProtocol || requestUrl.protocol.replace(':', '');

  if (sourceUrl.host !== expectedHost || sourceUrl.protocol !== `${expectedProtocol}:`) {
    return forbidden('Cross-origin requests are not allowed');
  }

  return null;
}

export async function requireApiUser(request, allowedRoles = null) {
  const user = await getCurrentUser();
  if (!user) return { response: unauthorized() };
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return { response: forbidden('Your role is not allowed to perform this action') };
  }
  return { user };
}

export function permitScopeWhere(user) {
  if (user.role === 'ADMIN') return {};
  if (user.role === 'PA') return { userId: user.id };
  if (user.role === 'PTWC') {
    return {
      OR: [
        { userId: user.id },
        { ptwcAssignedBy: user.id },
        { status: 'PENDING_PTWC', user: { role: 'PA' } },
      ],
    };
  }
  if (user.role === 'AA') {
    return {
      OR: [
        { status: { in: ['SUBMITTED', 'PENDING_AA_APPROVAL'] } },
        { aaApprovedBy: user.id },
      ],
    };
  }
  if (user.role === 'SC') {
    return {
      OR: [
        { status: { in: ['PENDING_SC_APPROVAL', 'AA_APPROVED'] } },
        { scApprovedBy: user.id },
      ],
    };
  }
  return { id: -1 };
}

export function canAccessPermit(user, permit) {
  if (!user || !permit) return false;
  if (user.role === 'ADMIN') return true;
  if (user.role === 'PA') return permit.userId === user.id;
  if (user.role === 'PTWC') {
    return permit.userId === user.id
      || permit.ptwcAssignedBy === user.id
      || (permit.status === 'PENDING_PTWC' && permit.user?.role === 'PA');
  }
  if (user.role === 'AA') {
    return ['SUBMITTED', 'PENDING_AA_APPROVAL'].includes(permit.status)
      || permit.aaApprovedBy === user.id;
  }
  if (user.role === 'SC') {
    return ['PENDING_SC_APPROVAL', 'AA_APPROVED'].includes(permit.status)
      || permit.scApprovedBy === user.id;
  }
  return false;
}

export function canEditPermit(user, permit) {
  if (!user || !permit || permit.workProgress === 'Completed') return false;
  if (isTerminalLifecycleStatus(permit.lifecycleStatus)) return false;
  if (['CLOSED', 'EXPIRED', 'CANCELLED', 'REJECTED_BY_AA', 'REJECTED_BY_SC'].includes(permit.status)) return false;
  if (user.role === 'ADMIN') return true;
  const ownsDraft = permit.userId === user.id
    && permit.status === 'DRAFT'
    && ['PA', 'PTWC'].includes(user.role);
  const reviewsPARequest = user.role === 'PTWC'
    && permit.status === 'PENDING_PTWC'
    && permit.user?.role === 'PA';
  return ownsDraft || reviewsPARequest;
}

export function canDeletePermit(user, permit) {
  return Boolean(user && permit && permit.status === 'DRAFT' && permit.lifecycleStatus === 'DRAFT' && (
    user.role === 'ADMIN'
    || (permit.userId === user.id && ['PTWC', 'PA'].includes(user.role))
  ));
}

export function canChangeWorkProgress(user, permit) {
  if (!user || !permit || !['PTWC', 'ADMIN'].includes(user.role)) return false;
  if (permit.lifecycleStatus !== 'ACTIVE') return false;
  if (permit.workProgress === 'Completed' || permit.workProgressStatus === 'COMPLETED') return false;
  if (user.role === 'ADMIN') return true;
  return canAccessPermit(user, permit);
}

export function approvalStatuses(role) {
  if (role === 'AA') return ['SUBMITTED', 'PENDING_AA_APPROVAL'];
  if (role === 'SC') return ['PENDING_SC_APPROVAL', 'AA_APPROVED'];
  return [];
}
