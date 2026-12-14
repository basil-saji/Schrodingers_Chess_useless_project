import { useEffect, useState } from 'react';
import { isRoomId } from '../multiplayer/protocol';

export type AppPath = '/' | '/single' | '/multi' | `/multi/${string}`;
export const roomPath = (id: string): AppPath => {
  if (!isRoomId(id)) throw new Error('Invalid room ID.');
  return `/multi/${id}`;
};

export function useAppPath() {
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const update = () => setPath(window.location.pathname);
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  const navigate = (next: AppPath, replace = false) => {
    if (next !== window.location.pathname) {
      history[replace ? 'replaceState' : 'pushState'](null, '', next + (new URLSearchParams(location.search).get('trace-match') === '1' ? '?trace-match=1' : ''));
      setPath(next);
    }
  };
  return { path, navigate };
}
