import { prisma } from '@/lib/prisma';

const ALLOWED_WORK_PROGRESS = [
  'New Permit',
  'In Progress',
  'Suspend',
  'Completed',
];

const INACTIVE_STATUSES = [
  'DRAFT',
  'REJECTED_BY_AA',
  'REJECTED_BY_SC',
  'CANCELLED',
  'EXPIRED',
];

// PATCH - Update work progress permit oleh PTWC (atau ADMIN) selama permit aktif dan belum Completed
export async function PATCH(request, { params }) {
  try {
    const { id } = await params;
    const permitId = Number.parseInt(id, 10);
    if (!Number.isInteger(permitId)) {
      return Response.json(
        { success: false, message: 'ID permit tidak valid.' },
        { status: 400 }
      );
    }

    const body = await request.json();
    const userId = Number.parseInt(body.userId, 10);
    const workProgress = typeof body.workProgress === 'string' ? body.workProgress.trim() : '';

    if (!Number.isInteger(userId)) {
      return Response.json(
        { success: false, message: 'User ID tidak valid.' },
        { status: 400 }
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true },
    });

    if (!user || !['PTWC', 'ADMIN'].includes(user.role)) {
      return Response.json(
        { success: false, message: 'Hanya PTWC yang dapat mengubah work progress.' },
        { status: 403 }
      );
    }

    if (!ALLOWED_WORK_PROGRESS.includes(workProgress)) {
      return Response.json(
        {
          success: false,
          message: `Nilai work progress tidak valid. Pilihan: ${ALLOWED_WORK_PROGRESS.join(', ')}`,
        },
        { status: 400 }
      );
    }

    const existingPermit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      select: { id: true, status: true, workProgress: true },
    });

    if (!existingPermit) {
      return Response.json(
        { success: false, message: 'Permit tidak ditemukan.' },
        { status: 404 }
      );
    }

    if (existingPermit.workProgress === 'Completed') {
      return Response.json(
        {
          success: false,
          message: 'Work progress sudah Completed dan tidak dapat diedit lagi.',
        },
        { status: 403 }
      );
    }

    if (user.role !== 'ADMIN' && INACTIVE_STATUSES.includes(existingPermit.status)) {
      return Response.json(
        {
          success: false,
          message: 'Work progress hanya dapat diupdate pada permit yang masih aktif/berjalan.',
        },
        { status: 403 }
      );
    }

    const updatedPermit = await prisma.permitPlanning.update({
      where: { id: permitId },
      data: { workProgress },
    });

    return Response.json({
      success: true,
      message: 'Work progress berhasil diperbarui.',
      data: updatedPermit,
    });
  } catch (error) {
    console.error('Error updating work progress:', error);
    return Response.json(
      {
        success: false,
        message: 'Gagal memperbarui work progress.',
        error: error.message,
      },
      { status: 500 }
    );
  }
}
