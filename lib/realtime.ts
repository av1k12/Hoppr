import { supabase } from '@/lib/supabase';
import type { RealtimeChannel } from '@supabase/supabase-js';

export function removeRealtimeChannel(channel: RealtimeChannel) {
  void channel.unsubscribe();
  supabase.removeChannel(channel);
}
