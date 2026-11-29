import { prisma } from '@/lib/prisma';
import { permitScopeWhere, requireApiUser } from '@/lib/apiSecurity';
import { runPermitScheduler } from '@/lib/operationalShiftService';

// GET - Mendapatkan statistik dashboard
export async function GET(request) {
  try {
    const auth = await requireApiUser(request, ['ADMIN', 'PTWC', 'PA', 'AA', 'SC']);
    if (auth.response) return auth.response;

    await runPermitScheduler(prisma);

    const where = permitScopeWhere(auth.user);
    
    // Get permit statistics
    const [
      activePermits,
      completedPermits,
      pendingApprovalPermits,
      expiredPermits,
      recentActivities,
      totalUsers
    ] = await Promise.all([
      // Active only within approved validity; Fully Approved has not activated yet
      prisma.permitPlanning.count({
        where: {
          ...where,
          lifecycleStatus: 'ACTIVE'
        }
      }),
      
      // Permanently closed permits
      prisma.permitPlanning.count({
        where: {
          ...where,
          lifecycleStatus: 'CLOSED'
        }
      }),
      
      // Pending approval permits
      prisma.permitPlanning.count({
        where: {
          ...where,
          lifecycleStatus: 'PENDING_APPROVAL'
        }
      }),
      
      // Expired permits
      prisma.permitPlanning.count({
        where: {
          ...where,
          lifecycleStatus: 'EXPIRED'
        }
      }),
      
      // Recent activities (last 10 permits with status changes)
      prisma.permitPlanning.findMany({
        where: Object.keys(where).length > 0 ? where : undefined,
        include: {
          user: {
            select: {
              name: true
            }
          }
        },
        orderBy: { updatedAt: 'desc' },
        take: 10
      }),
      
      // Total users count (if admin)
      auth.user.role === 'ADMIN' ? prisma.user.count() : null
    ]);
    
    // Format recent activities
    const formattedActivities = recentActivities.map(permit => {
      let action, type;
      const timeAgo = getTimeAgo(permit.updatedAt);
      
      switch (permit.lifecycleStatus) {
        case 'APPROVED':
          action = `Permit ${permit.workType || 'Work'} fully approved; menunggu masa berlaku`;
          type = 'success';
          break;
        case 'ACTIVE':
          action = `Permit ${permit.workType || 'Work'} aktif dalam masa berlaku`;
          type = 'success';
          break;
        case 'PENDING_APPROVAL':
          action = `Permit ${permit.workType || 'Work'} dalam review`;
          type = 'warning';
          break;
        case 'CLOSED':
          action = `Permit ${permit.workType || 'Work'} ditutup permanen`;
          type = 'info';
          break;
        case 'EXPIRED':
          action = `Permit ${permit.workType || 'Work'} kedaluwarsa`;
          type = 'error';
          break;
        case 'CANCELLED':
          action = `Permit ${permit.workType || 'Work'} dibatalkan`;
          type = 'error';
          break;
        case 'REJECTED':
          action = `Permit ${permit.workType || 'Work'} ditolak`;
          type = 'error';
          break;
        case 'DRAFT':
          action = `Permit ${permit.workType || 'Work'} dibuat atau diajukan ke PTWC`;
          type = 'default';
          break;
        default:
          action = `Permit ${permit.workType || 'Work'} diperbarui`;
          type = 'default';
      }
      
      return {
        action,
        time: timeAgo,
        type,
        permitNumber: permit.permitNumber,
        location: permit.workLocation
      };
    });
    
    // Prepare response data
    const stats = {
      activePermits,
      completedPermits,
      pendingApprovalPermits,
      expiredPermits,
      recentActivities: formattedActivities,
      ...(totalUsers !== null && { totalUsers })
    };
    
    return Response.json({
      success: true,
      data: stats
    });
    
  } catch (error) {
    console.error('Error fetching dashboard stats:', error);
    
    return Response.json({
      success: false,
      message: 'Failed to fetch dashboard statistics'
    }, { status: 500 });
  }
}

// Helper function to calculate time ago
function getTimeAgo(date) {
  const now = new Date();
  const diffInMinutes = Math.floor((now - new Date(date)) / (1000 * 60));
  
  if (diffInMinutes < 1) {
    return 'Baru saja';
  } else if (diffInMinutes < 60) {
    return `${diffInMinutes} menit lalu`;
  } else if (diffInMinutes < 1440) { // 24 hours
    const hours = Math.floor(diffInMinutes / 60);
    return `${hours} jam lalu`;
  } else {
    const days = Math.floor(diffInMinutes / 1440);
    return `${days} hari lalu`;
  }
}
