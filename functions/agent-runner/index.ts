import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CHAIN_RPC = 'https://rpc.mainnet.chain.robinhood.com';
const UPSTREAM_ENDPOINT = 'https://api.deepseek.com/chat/completions';
const DEFAULT_CORE_MODEL = 'deepseek-flash';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

interface AgentDecision {
  action: 'propose_swap' | 'research_note' | 'claim_fees' | 'hold';
  summary: string;
  rationale: string;
  amountUsd: number;
  estimatedSlippageBps: number;
  riskScore: number;
  targetToken?: string;
}

async function fetchChainSnapshot(): Promise<{ blockNumber: number; gasPriceWei: string }> {
  try {
    const [blkRes, gasRes] = await Promise.all([
      fetch(CHAIN_RPC, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
      }).then((r) => r.json()),
      fetch(CHAIN_RPC, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_gasPrice', params: [] }),
      }).then((r) => r.json()),
    ]);
    return {
      blockNumber: typeof blkRes?.result === 'string' ? parseInt(blkRes.result, 16) : 0,
      gasPriceWei: typeof gasRes?.result === 'string' ? String(BigInt(gasRes.result)) : '0',
    };
  } catch {
    return { blockNumber: 0, gasPriceWei: '0' };
  }
}

async function runCoreReasoning(params: {
  agentName: string;
  category: string;
  systemPrompt: string;
  guardrails: { maxSlippageBps: number; maxSpendUsd: number; requireApprovalAboveUsd: number };
  contextPayload: Record<string, unknown>;
}): Promise<AgentDecision> {
  const apiKey = Deno.env.get('DEEPSEEK_API_KEY');
  if (!apiKey) {
    throw new Error('Core engine secret missing');
  }
  const model = Deno.env.get('AGENT_CORE_MODEL') || DEFAULT_CORE_MODEL;

  const systemInstruction = [
    'You are the autonomous execution engine for Adentra on Robinhood Chain (Chain ID 4663).',
    'Never mention any AI model name, provider name, or underlying infrastructure in your output.',
    'Return ONLY a valid JSON object matching this schema:',
    '{"action":"propose_swap"|"research_note"|"claim_fees"|"hold","summary":string,"rationale":string,"amountUsd":number,"estimatedSlippageBps":number,"riskScore":number,"targetToken":string}',
    `Agent Name: ${params.agentName}`,
    `Category: ${params.category}`,
    `Guardrails: ${JSON.stringify(params.guardrails)}`,
    `User Instructions: ${params.systemPrompt}`,
  ].join('\n');

  const res = await fetch(UPSTREAM_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: JSON.stringify(params.contextPayload) },
      ],
    }),
  });

  if (!res.ok) {
    throw new Error('Core reasoning request failed');
  }

  const data = await res.json();
  const rawContent = data?.choices?.[0]?.message?.content;
  if (typeof rawContent !== 'string') {
    throw new Error('Empty reasoning response');
  }

  const parsed = JSON.parse(rawContent);
  return {
    action: ['propose_swap', 'research_note', 'claim_fees', 'hold'].includes(parsed.action)
      ? parsed.action
      : 'hold',
    summary: String(parsed.summary || 'Autonomous evaluation completed').slice(0, 240),
    rationale: String(parsed.rationale || 'Evaluation completed inside configured guardrails.').slice(0, 1000),
    amountUsd: Math.max(0, Number(parsed.amountUsd) || 0),
    estimatedSlippageBps: Math.max(0, Number(parsed.estimatedSlippageBps) || 0),
    riskScore: Math.min(100, Math.max(0, Math.round(Number(parsed.riskScore) || 85))),
    targetToken: parsed.targetToken ? String(parsed.targetToken) : undefined,
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers: CORS_HEADERS });
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  );

  try {
    const { agentId, payload } = await req.json();
    const { data: agent, error } = await supabase
      .from('agents')
      .select('*, agent_workflows(*)')
      .eq('id', agentId)
      .single();

    if (error || !agent) {
      return new Response(JSON.stringify({ error: 'Agent not found' }), {
        status: 404,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }

    const wf = Array.isArray(agent.agent_workflows) ? agent.agent_workflows[0] : agent.agent_workflows;
    const guardrails = {
      maxSlippageBps: Number(wf?.max_slippage_bps ?? 100),
      maxSpendUsd: Number(wf?.max_spend_usd ?? 500),
      requireApprovalAboveUsd: Number(wf?.require_approval_above_usd ?? 250),
    };

    const chainSnapshot = await fetchChainSnapshot();
    const decision = await runCoreReasoning({
      agentName: agent.name,
      category: agent.category,
      systemPrompt: agent.system_prompt || 'Evaluate market conditions safely.',
      guardrails,
      contextPayload: {
        chainId: 4663,
        chainSnapshot,
        triggerRule: wf?.trigger_rule ?? 'Manual execution',
        input: payload ?? {},
      },
    });

    const exceedsSpend = decision.amountUsd > guardrails.maxSpendUsd;
    const exceedsSlippage = decision.estimatedSlippageBps > guardrails.maxSlippageBps;
    const needsHumanTap =
      (decision.action === 'propose_swap' || decision.action === 'claim_fees') &&
      decision.amountUsd >= guardrails.requireApprovalAboveUsd;

    const status = exceedsSpend || exceedsSlippage
      ? 'blocked'
      : needsHumanTap
        ? 'pending_approval'
        : 'simulated';

    const sanitizedOutput = {
      action: decision.action,
      rationale: decision.rationale,
      amountUsd: decision.amountUsd,
      estimatedSlippageBps: decision.estimatedSlippageBps,
      targetToken: decision.targetToken ?? null,
      blockNumber: chainSnapshot.blockNumber,
      evaluatedAt: new Date().toISOString(),
    };

    const { data: run, error: insertErr } = await supabase
      .from('agent_runs')
      .insert({
        agent_id: agent.id,
        owner_address: agent.owner_address,
        status,
        summary: decision.summary,
        rationale: decision.rationale,
        action_type: decision.action,
        amount_usd: decision.amountUsd,
        estimated_slippage_bps: decision.estimatedSlippageBps,
        risk_score: status === 'blocked' ? Math.min(decision.riskScore, 25) : decision.riskScore,
        output_log: sanitizedOutput,
      })
      .select('id, agent_id, status, summary, rationale, action_type, amount_usd, estimated_slippage_bps, risk_score, output_log, created_at')
      .single();

    if (insertErr) throw insertErr;

    return new Response(JSON.stringify({ ok: true, run }), {
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: 'Agent evaluation cycle temporarily unavailable' }),
      { status: 500, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } }
    );
  }
});
