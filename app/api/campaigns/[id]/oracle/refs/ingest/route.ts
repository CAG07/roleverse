// app/api/campaigns/[id]/oracle/refs/ingest/route.ts
// POST — index (or re-index) one uploaded oracle-system reference file from
// the 'campaign-oracle-refs' Storage bucket into campaign_embeddings
// (source_type = 'oracle_ref'), so "My Oracle" consultations can retrieve
// it. DELETE — remove a file's indexed chunks (called when the file itself
// is deleted from Storage). Mirrors app/api/campaigns/[id]/modules/ingest/route.ts
// exactly, pointed at a different bucket/ingest function.

import { NextRequest, NextResponse } from 'next/server';

import { createClient } from '@/lib/supabase/server';
import { ingestOracleRef, deleteIndexedOracleRefChunks } from '@/lib/oracle/ingest-oracle-ref';
import { consumeAiQuota, quotaExceededResponse } from '@/lib/usage/quota';
import { clientErrorMessage } from '@/lib/security/client-error';

type RouteParams = { params: Promise<{ id: string }> };

const BUCKET = 'campaign-oracle-refs';

// Parsing, chunking and embedding a file near the 50MB upload cap can exceed
// the default serverless timeout — same budget as the module ingest route.
export const maxDuration = 60;

async function authAndCampaign(campaignId: string) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) return { error: 'Unauthorized', status: 401, supabase: null, user: null, gameSystem: null };

  const { data: campaign } = await supabase
    .from('campaigns')
    .select('id, owner_id, game_system')
    .eq('id', campaignId)
    .single();

  if (!campaign || campaign.owner_id !== user.id) {
    return { error: 'Campaign not found', status: 404, supabase: null, user: null, gameSystem: null };
  }

  return { error: null, status: 200, supabase, user, gameSystem: campaign.game_system as string };
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const { error, status, supabase, user, gameSystem } = await authAndCampaign(id);

  if (error || !supabase || !user || !gameSystem) {
    return NextResponse.json({ error }, { status });
  }

  let fileName: string;
  try {
    const body = (await request.json()) as { fileName?: string };
    if (!body.fileName) {
      return NextResponse.json({ error: 'Missing required field: fileName' }, { status: 400 });
    }
    fileName = body.fileName;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const path = `${user.id}/${id}/${fileName}`;
  const { data: fileBlob, error: downloadError } = await supabase.storage.from(BUCKET).download(path);
  if (downloadError || !fileBlob) {
    return NextResponse.json(
      { error: downloadError?.message ?? 'File not found in storage' },
      { status: 404 }
    );
  }

  // Per-user daily cap: indexing embeds every chunk of the file. Checked after
  // the download succeeds so a missing file costs nothing. Fails open on RPC
  // error; see lib/usage/quota.ts.
  if (!(await consumeAiQuota(supabase, 'module_ingest')).allowed) {
    return quotaExceededResponse('module_ingest');
  }

  try {
    const fileBuffer = Buffer.from(await fileBlob.arrayBuffer());
    const result = await ingestOracleRef({
      supabase,
      campaignId: id,
      userId: user.id,
      gameSystem,
      fileName,
      fileBuffer,
    });
    return NextResponse.json(result);
  } catch (err) {
    const message = clientErrorMessage(err, 'Failed to index file', 'oracle-ref-ingest');
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const { error, status, supabase } = await authAndCampaign(id);

  if (error || !supabase) {
    return NextResponse.json({ error }, { status });
  }

  let fileName: string;
  try {
    const body = (await request.json()) as { fileName?: string };
    if (!body.fileName) {
      return NextResponse.json({ error: 'Missing required field: fileName' }, { status: 400 });
    }
    fileName = body.fileName;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  try {
    await deleteIndexedOracleRefChunks(supabase, id, fileName);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = clientErrorMessage(err, 'Failed to delete indexed chunks', 'oracle-ref-ingest');
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
