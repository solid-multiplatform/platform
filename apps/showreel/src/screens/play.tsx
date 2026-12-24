import { Pending } from './Pending';
import { useRouter } from '../shell/router';

export default function Play() {
  const router = useRouter();
  return (
    <Pending heading={'Playing ' + (router.current().params['id'] ?? '')} />
  );
}
