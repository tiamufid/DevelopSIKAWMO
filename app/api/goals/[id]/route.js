import { GoalModel } from '@/models/User';
import { badRequest, forbidden, notFound, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';

const GOAL_STATUSES = ['PENDING', 'IN_PROGRESS', 'COMPLETED'];

async function getOwnedGoal(goalId, user) {
  const goal = await GoalModel.getGoalById(goalId);
  if (!goal) return { response: notFound('Goal not found') };
  if (user.role !== 'ADMIN' && goal.userId !== user.id) {
    return { response: forbidden('You are not allowed to access this goal') };
  }
  return { goal };
}

export async function GET(request, { params }) {
  try {
    const auth = await requireApiUser(request);
    if (auth.response) return auth.response;

    const { id } = await params;
    const goalId = parseId(id);
    if (!goalId) return badRequest('Invalid goal ID');

    const result = await getOwnedGoal(goalId, auth.user);
    if (result.response) return result.response;
    return Response.json({ success: true, data: result.goal }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Error fetching goal:', error);
    return Response.json({ success: false, message: 'Failed to fetch goal' }, { status: 500 });
  }
}

export async function PUT(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request);
    if (auth.response) return auth.response;

    const { id } = await params;
    const goalId = parseId(id);
    if (!goalId) return badRequest('Invalid goal ID');

    const owned = await getOwnedGoal(goalId, auth.user);
    if (owned.response) return owned.response;

    const body = await request.json();
    const { title, description, status } = body;
    if (typeof title !== 'string' || !title.trim()) return badRequest('Title is required');
    if (!GOAL_STATUSES.includes(status)) return badRequest('Invalid goal status');

    const goal = await GoalModel.updateGoal(goalId, { title: title.trim(), description, status });
    return Response.json({ success: true, message: 'Goal updated successfully', data: goal });
  } catch (error) {
    console.error('Error updating goal:', error);
    return Response.json({ success: false, message: 'Failed to update goal' }, { status: 500 });
  }
}

export async function DELETE(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request);
    if (auth.response) return auth.response;

    const { id } = await params;
    const goalId = parseId(id);
    if (!goalId) return badRequest('Invalid goal ID');

    const owned = await getOwnedGoal(goalId, auth.user);
    if (owned.response) return owned.response;

    const deleted = await GoalModel.deleteGoal(goalId);
    if (!deleted) return notFound('Goal not found');
    return Response.json({ success: true, message: 'Goal deleted successfully' });
  } catch (error) {
    console.error('Error deleting goal:', error);
    return Response.json({ success: false, message: 'Failed to delete goal' }, { status: 500 });
  }
}
