import { NextResponse } from 'next/server';
import { getModelDetail } from '@/lib/entityDetail';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_STORE = { 'cache-control': 'no-store, max-age=0' };

export async function GET(request: Request): Promise<NextResponse> {
  const query = new URL(request.url).searchParams;
  const model = query.get('model') ?? '';
  const common = query.get('common') ?? '';
  if (!model.trim() && !common.trim()) {
    return NextResponse.json(
      {
        error: 'invalid_model',
        message: 'The model or common query parameter is required.',
      },
      { status: 400, headers: NO_STORE },
    );
  }
  const card = query.get('card') ?? 'estimated';
  const provider = query.get('provider');
  const variant = query.get('variant');
  const from = query.get('from');
  const to = query.get('to');

  try {
    const detail = await getModelDetail({ model, common, provider, variant, card, from, to });
    if (!detail) {
      const target = common.trim() || model;
      return NextResponse.json(
        { error: 'model_not_found', message: `No model matches ${target}.` },
        { status: 404, headers: NO_STORE },
      );
    }
    return NextResponse.json(detail, { headers: NO_STORE });
  } catch (error) {
    console.error('[api/model] failed', error);
    return NextResponse.json(
      {
        error: 'model_unavailable',
        message: error instanceof Error ? error.message : 'unknown error',
      },
      { status: 500, headers: NO_STORE },
    );
  }
}
