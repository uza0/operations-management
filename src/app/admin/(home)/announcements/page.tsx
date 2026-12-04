import { requireRole } from '@/server/auth/rbac';
import { GeneralAnnouncementsPage } from '@/features/announcements/GeneralAnnouncementsPage';

export const dynamic = 'force-dynamic';

export default async function AdminGeneralAnnouncementsPage() {
  await requireRole('ADMIN');
  return <GeneralAnnouncementsPage />;
}
