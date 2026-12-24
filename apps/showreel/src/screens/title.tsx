import { Pending } from './Pending';
import { useRouter } from '../shell/router';

export default function Title() {
  const router = useRouter();
  return <Pending heading={'Title ' + (router.current().params['id'] ?? '')} />;
}
