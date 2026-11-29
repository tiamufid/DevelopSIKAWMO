import { GoalModel } from '@/models/User';
import { badRequest, requireApiUser, validateCsrf } from '@/lib/apiSecurity';

const GOAL_STATUSES = ['PENDING', 'IN_PROGRESS', 'COMPLETED'];

export async function GET(request) {
  try {
    const auth = await requireApiUser(request);
    if (auth.response) return auth.response;

    const goals = await GoalModel.getAllGoals(auth.user.role === 'ADMIN' ? null : auth.user.id);
    return Response.json({ success: true, data: goals }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Error fetching goals:', error);
    return Response.json({ success: false, message: 'Failed to fetch goals' }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request);
    if (auth.response) return auth.response;

    const body = await request.json();
    const { title, description, status = 'PENDING' } = body;
    if (typeof title !== 'string' || !title.trim()) {
      return badRequest('Title is required');
    }
    if (!GOAL_STATUSES.includes(status)) {
      return badRequest('Invalid goal status');
    }

    const goal = await GoalModel.createGoal({
      title: title.trim(),
      description,
      status,
      userId: auth.user.id,
    });

    return Response.json({ success: true, message: 'Goal created successfully', data: goal }, { status: 201 });
  } catch (error) {
    console.error('Error creating goal:', error);
    return Response.json({ success: false, message: 'Failed to create goal' }, { status: 500 });
  }
}
