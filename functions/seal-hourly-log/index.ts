import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return '0x' + Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async () => {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  );
  const now = new Date();
  const windowEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), 0, 0);
  const windowStart = new Date(windowEnd.getTime() - 3600 * 1000);
  const sealNumber = Math.floor(windowEnd.getTime() / 3600000);

  const { data: runs } = await supabase
    .from('agent_runs')
    .select('id, agent_id, status, created_at')
    .gte('created_at', windowStart.toISOString())
    .lt('created_at', windowEnd.toISOString());

  const leaves = (runs ?? []).map((r) => `${r.id}:${r.agent_id}:${r.status}:${r.created_at}`).sort();
  const merkleRoot = await sha256Hex(leaves.join('|') || `empty:${sealNumber}`);

  await supabase.from('hourly_seals').upsert({
    seal_number: sealNumber,
    window_start: windowStart.toISOString(),
    window_end: windowEnd.toISOString(),
    merkle_root: merkleRoot,
    checks_count: leaves.length,
  });

  return new Response(JSON.stringify({ sealNumber, merkleRoot, checks: leaves.length }), {
    headers: { 'Content-Type': 'application/json' },
  });
});
