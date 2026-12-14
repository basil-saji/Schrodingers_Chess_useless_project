import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export function clientWithBrowserKey(browserKey: string | undefined) {
  return url && browserKey ? createClient(url, browserKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }) : null;
}

export const supabase = clientWithBrowserKey(key);
