import { NextResponse } from 'next/server';
import { getSystemSnapshot } from '@/lib/systemStats';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(): Promise<NextResponse> {
  try {
    const snapshot = await getSystemSnapshot();
    return NextResponse.json(snapshot, {
      headers: { 'cache-control': 'no-store, max-age=0' },
    });
  } catch (error) {
    console.error('[api/system] failed', error);
    return NextResponse.json(
      {
        error: 'system_unavailable',
        message: error instanceof Error ? error.message : 'unknown error',
      },
      { status: 500 },
    );
  }
}
