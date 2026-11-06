/**
 * Whether the service's last health probe failed, for surfaces that show counts which cannot be
 * kept current without it. Reads the probe the top bar runs; it starts none of its own.
 */

import { keys, useApiQuery } from '../api/queryClient.ts';

export function useServiceDown(): boolean {
  const { data } = useApiQuery({
    queryKey: keys.health,
    queryFn: () => Promise.resolve(true),
    enabled: false,
  });
  return data === false;
}
