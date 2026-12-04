import { useParams } from 'react-router';
import { SettingsPage } from '@/client/features/settings';

export default function AdminDashboardPage() {
  const { section = 'general' } = useParams<{ section: string }>();
  return <SettingsPage section={section} />;
}
