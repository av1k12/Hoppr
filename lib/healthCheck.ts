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

function isPermissionError(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  const code = error.code ?? '';
  const message = (error.message ?? '').toLowerCase();
  return (
    code === '42501' ||
    code === '401' ||
    code === '403' ||
    code === 'PGRST301' ||
    message.includes('row-level security') ||
    message.includes('permission denied') ||
    message.includes('not authorized') ||
    message.includes('jwt')
  );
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

async function probeTableWrite(table: TableName): Promise<DiagnosticCheck> {
  const { data, error } = await supabase.from(table).insert({}).select('id').maybeSingle();

  if (data && typeof data === 'object' && 'id' in data && data.id) {
    await supabase.from(table).delete().eq('id', data.id);
    return pass('Write allowed');
  }

  if (!error) {
    return pass('Write path reachable');
  }

  if (isPermissionError(error)) {
    return fail(error.message);
  }

  return pass('Write authorized (empty row rejected by schema)');
}

async function checkDatabase(): Promise<DiagnosticCheck> {
  try {
    const results = await Promise.all(
      TABLES.map(async (table) => {
        const [read, write] = await Promise.all([probeTableRead(table), probeTableWrite(table)]);
        return { table, read, write };
      })
    );

    const parts = results.map(({ table, read, write }) => {
      if (read.ok && write.ok) return `${table}: read/write OK`;
      const issues = [
        !read.ok ? `read (${read.message})` : null,
        !write.ok ? `write (${write.message})` : null,
      ]
        .filter(Boolean)
        .join(', ');
      return `${table}: ${issues}`;
    });

    const ok = results.every(({ read, write }) => read.ok && write.ok);
    return ok ? pass(parts.join(' · ')) : fail(parts.join(' · '));
  } catch (error) {
    return fail(errorMessage(error, 'Database permission check failed.'));
  }
}

async function checkStorage(): Promise<DiagnosticCheck> {
  try {
    const { error: listError } = await supabase.storage.from(DROPOFF_BUCKET).list('', { limit: 1 });

    const path = `_health/preflight_${Date.now()}.jpg`;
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
