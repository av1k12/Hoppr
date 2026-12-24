import { isOnlineFromNetInfo } from '@/stores/network';
import { supabase } from '@/lib/supabase';
import NetInfo from '@react-native-community/netinfo';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';

export type DiagnosticCheck = {
  ok: boolean;
  message: string;
};

export type DiagnosticReport = {
  passed: boolean;
  checks: Record<string, DiagnosticCheck>;
};

export const HEALTH_CHECK_ORDER = [
  { key: 'auth', label: 'Auth' },
  { key: 'database', label: 'Database' },
  { key: 'storage', label: 'Storage' },
  { key: 'location', label: 'Location' },
  { key: 'camera', label: 'Camera' },
  { key: 'network', label: 'Network' },
] as const;

const DROPOFF_BUCKET = 'dropoff-photos';
const TABLES = ['orders', 'active_walks', 'order_messages'] as const;

type TableName = (typeof TABLES)[number];

function fail(message: string): DiagnosticCheck {
  return { ok: false, message };
}

function pass(message: string): DiagnosticCheck {
  return { ok: true, message };
}

function errorMessage(error: unknown, fallback: string) {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: string }).message;
    if (message) return message;
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

async function checkNetwork(): Promise<DiagnosticCheck> {
  try {
    const state = await NetInfo.fetch();
    if (isOnlineFromNetInfo(state)) {
      const kind = state.type && state.type !== 'unknown' ? ` via ${state.type}` : '';
      return pass(`Device is online${kind}.`);
    }
    return fail('No internet connection. Reconnect and run the check again.');
  } catch (error) {
    return fail(errorMessage(error, 'Could not read network status.'));
  }
}

async function checkAuth(): Promise<DiagnosticCheck> {
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return fail('Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_ANON_KEY.');
  }

  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) {
      return fail(`Could not restore a session: ${sessionError.message}`);
    }

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) {
      if (!sessionData.session) {
        return fail(`Auth is reachable, but no session is restored: ${userError.message}`);
      }
      return fail(`Stored session was rejected: ${userError.message}`);
    }

    if (!userData.user) {
      return fail('Auth is reachable, but no user session was restored.');
    }

    const label = userData.user.email ?? userData.user.id;
    return pass(`Connected. Session restored for ${label}.`);
  } catch (error) {
    return fail(errorMessage(error, 'Supabase auth is unreachable.'));
  }
}

async function probeTableRead(table: TableName): Promise<DiagnosticCheck> {
  const { error } = await supabase.from(table).select('id').limit(1);
  if (error) {
    return fail(error.message);
  }
  return pass('Read allowed');
}

// NOTE: the database check is intentionally read-only. An earlier version
// probed writes with an empty insert, but under RLS those inserts fail
// (and would create junk rows), so a write probe reports a false failure.
// Write paths are exercised by the real order/walk flows instead.
async function checkDatabase(): Promise<DiagnosticCheck> {
  try {
    const results = await Promise.all(
      TABLES.map(async (table) => {
        const read = await probeTableRead(table);
        return { table, read };
      })
    );

    const parts = results.map(({ table, read }) => {
      if (read.ok) return `${table}: read OK`;
      return `${table}: read (${read.message})`;
    });

    const ok = results.every(({ read }) => read.ok);
    return ok ? pass(parts.join(' · ')) : fail(parts.join(' · '));
  } catch (error) {
    return fail(errorMessage(error, 'Database permission check failed.'));
  }
}

async function checkStorage(): Promise<DiagnosticCheck> {
  try {
    const { data: userData, error: userError } = await supabase.auth.getUser();
    const userId = userData?.user?.id;
    if (userError || !userId) {
      return fail('Sign in is required to probe storage uploads.');
    }

    const { error: listError } = await supabase.storage.from(DROPOFF_BUCKET).list('', { limit: 1 });

    // The probe lives under the user's own folder: the dropoff-photos
    // storage policy only allows uploads into your own folder (receipts,
    // health probes) or an order you are a party to (pickup/dropoff
    // photos), so a shared `_health/` prefix would be rejected.
    const path = `${userId}/preflight_${Date.now()}.jpg`;
    const probe = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const { error: uploadError } = await supabase.storage.from(DROPOFF_BUCKET).upload(path, probe, {
      contentType: 'image/jpeg',
      upsert: false,
    });

    if (!uploadError) {
      await supabase.storage.from(DROPOFF_BUCKET).remove([path]);
      return pass(`${DROPOFF_BUCKET} accepts dropoff-proof uploads.`);
    }

    if (!listError) {
      return fail(`Bucket is readable, but uploads failed: ${uploadError.message}`);
    }

    return fail(uploadError.message || listError.message);
  } catch (error) {
    return fail(errorMessage(error, `Could not reach the ${DROPOFF_BUCKET} bucket.`));
  }
}

function describePermission(status: string, granted: boolean) {
  if (granted) return 'granted';
  return status || 'not granted';
}

async function checkLocation(): Promise<DiagnosticCheck> {
  try {
    let permission = await Location.getForegroundPermissionsAsync();
    if (permission.status !== 'granted') {
      permission = await Location.requestForegroundPermissionsAsync();
    }

    const ok = permission.status === 'granted';
    return ok
      ? pass('Foreground location permission is granted.')
      : fail(`Foreground location is ${describePermission(permission.status, permission.granted)}.`);
  } catch (error) {
    return fail(errorMessage(error, 'Could not read location permission status.'));
  }
}

async function checkCamera(): Promise<DiagnosticCheck> {
  try {
    let camera = await ImagePicker.getCameraPermissionsAsync();
    if (camera.status !== 'granted') {
      camera = await ImagePicker.requestCameraPermissionsAsync();
    }

    let library = await ImagePicker.getMediaLibraryPermissionsAsync();
    if (library.status !== 'granted') {
      library = await ImagePicker.requestMediaLibraryPermissionsAsync();
    }

    const cameraStatus = camera.status;
    const mediaStatus = library.status;
    const ok = cameraStatus === 'granted' && mediaStatus === 'granted';

    return ok
      ? pass('Camera and media library permissions are granted.')
      : fail(
          `Camera is ${describePermission(cameraStatus, camera.granted)}; media library is ${describePermission(mediaStatus, library.granted)}.`
        );
  } catch (error) {
    return fail(errorMessage(error, 'Could not read camera or media library permission status.'));
  }
}

export async function runDiagnostics(): Promise<DiagnosticReport> {
  const [network, auth, database, storage, location, camera] = await Promise.all([
    checkNetwork(),
    checkAuth(),
    checkDatabase(),
    checkStorage(),
    checkLocation(),
    checkCamera(),
  ]);

  const checks: Record<string, DiagnosticCheck> = {
    auth,
    database,
    storage,
    location,
    camera,
    network,
  };

  return {
    passed: Object.values(checks).every((check) => check.ok),
    checks,
  };
}
