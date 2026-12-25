import { NextResponse } from 'next/server';
import { getSystemHistory, getSystemSnapshot } from '@/lib/systemStats';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const snapshot = await getSystemSnapshot();
    const wantsHistory = new URL(request.url).searchParams.get('history') === '1';
    const body = wantsHistory ? { ...snapshot, history: getSystemHistory() } : snapshot;
    return NextResponse.json(body, {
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
