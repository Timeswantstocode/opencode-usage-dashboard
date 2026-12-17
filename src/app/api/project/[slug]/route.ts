import { NextResponse } from 'next/server';
import { getProjectDetail } from '@/lib/entityDetail';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_STORE = { 'cache-control': 'no-store, max-age=0' };

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<NextResponse> {
  const { slug } = await params;
  const query = new URL(request.url).searchParams;
  const card = query.get('card') ?? 'estimated';
  const from = query.get('from');
  const to = query.get('to');

  try {
    const detail = await getProjectDetail(slug, { card, from, to });
    if (!detail) {
      return NextResponse.json(
        { error: 'project_not_found', message: `No project matches ${slug}.` },
        { status: 404, headers: NO_STORE },
      );
    }
    return NextResponse.json(detail, { headers: NO_STORE });
  } catch (error) {
    console.error('[api/project] failed', error);
    return NextResponse.json(
      {
        error: 'project_unavailable',
        message: error instanceof Error ? error.message : 'unknown error',
      },
      { status: 500, headers: NO_STORE },
    );
  }
}
