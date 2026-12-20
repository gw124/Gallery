/**
 * Gallery GitHub OAuth Worker（仅管理员登录，方案参考同作者的 HomePage）
 *
 * 作用：
 * 1. 用服务端保存的 Client Secret 把 GitHub 授权码换成 access token
 * 2. 只允许 ADMIN_USERS 中的 GitHub 用户名登录（个人站点，无注册、无游客）
 * 3. 支持 refresh_token 续期；刷新时同样重新校验管理员身份
 * 4. token 返回给 Gallery 后台页面，由管理员浏览器调用 GitHub Git Data API 写入配置的内容分支（本仓库为 main）
 *
 * 环境变量 / Secret（详见同目录 README.md）：
 * - GITHUB_CLIENT_ID      Gallery 专用 GitHub OAuth App Client ID（普通变量）
 * - GITHUB_CLIENT_SECRET  对应 Client Secret（务必用 Secret 保存）
 * - ALLOWED_ORIGINS       允许调用 Worker 的后台 Origin，英文逗号分隔，带协议且不带结尾斜杠
 *                         例如 https://image.gw124.com,http://localhost:8000
 * - ADMIN_USERS           允许登录的 GitHub 用户名，英文逗号分隔，例如 GWen124
 *
 * 注意：本 Worker 不保存媒体、不持有 GitHub 写入 token；它只做 OAuth 换票与白名单校验。
 * 建议为 Gallery 单独创建 OAuth App，不要复用其它站点的 Client Secret。
 */

const BASE_CORS_HEADERS = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function parseList(value) {
  if (!value || typeof value !== 'string') return [];
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function parseUserList(value) {
  return parseList(value).map((item) => item.toLowerCase());
}

function isAllowedOrigin(origin, env) {
  return Boolean(origin) && parseList(env.ALLOWED_ORIGINS).includes(origin);
}

function handleCORS(request, env) {
  const origin = request.headers.get('Origin');
  if (isAllowedOrigin(origin, env)) {
    return {
      ...BASE_CORS_HEADERS,
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
    };
  }
  return { ...BASE_CORS_HEADERS };
}

function jsonResponse(payload, status, request, env) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...handleCORS(request, env),
    },
  });
}

async function readJsonBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

async function fetchGitHubUsername(accessToken) {
  const response = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Gallery-OAuth-Worker',
    },
  });

  if (!response.ok) return { ok: false, status: response.status };

  const data = await response.json().catch(() => null);
  if (!data || typeof data.login !== 'string' || !data.login) {
    return { ok: false, status: 400 };
  }
  return { ok: true, username: data.login };
}

async function requestToken(payload, env) {
  let response;
  try {
    response = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'Gallery-OAuth-Worker',
      },
      body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, ...payload }),
    });
  } catch {
    return { ok: false, status: 502, error: 'GitHub 授权服务暂时不可用' };
  }

  if (!response.ok) {
    return { ok: false, status: 502, error: 'GitHub 授权服务暂时不可用' };
  }

  const data = await response.json().catch(() => null);
  if (!data || data.error || typeof data.access_token !== 'string' || !data.access_token) {
    return { ok: false, status: 400, error: data?.error_description || data?.error || '获取访问令牌失败' };
  }
  return { ok: true, data };
}

function tokenPayload(data) {
  return {
    access_token: data.access_token,
    token_type: data.token_type,
    scope: data.scope,
    refresh_token: data.refresh_token,
    expires_in: data.expires_in,
  };
}

async function handleCallback(request, env) {
  const body = await readJsonBody(request);
  const code = body?.code;
  if (typeof code !== 'string' || !code) {
    return jsonResponse({ error: '缺少授权码' }, 400, request, env);
  }

  const tokenResult = await requestToken({
    code,
    ...(typeof body.redirect_uri === 'string' && body.redirect_uri ? { redirect_uri: body.redirect_uri } : {}),
  }, env);
  if (!tokenResult.ok) {
    return jsonResponse({ error: tokenResult.error }, tokenResult.status, request, env);
  }

  const userResult = await fetchGitHubUsername(tokenResult.data.access_token);
  if (!userResult.ok) {
    return jsonResponse({ error: '获取 GitHub 用户信息失败' }, 400, request, env);
  }

  if (!parseUserList(env.ADMIN_USERS).includes(userResult.username.toLowerCase())) {
    return jsonResponse({ error: `UNAUTHORIZED:${userResult.username}` }, 403, request, env);
  }

  return jsonResponse(tokenPayload(tokenResult.data), 200, request, env);
}

async function handleRefresh(request, env) {
  const body = await readJsonBody(request);
  const refreshToken = body?.refresh_token;
  if (typeof refreshToken !== 'string' || !refreshToken) {
    return jsonResponse({ error: '缺少 refresh_token' }, 400, request, env);
  }

  const tokenResult = await requestToken({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  }, env);
  if (!tokenResult.ok) {
    return jsonResponse({ error: tokenResult.error }, tokenResult.status, request, env);
  }

  const userResult = await fetchGitHubUsername(tokenResult.data.access_token);
  if (!userResult.ok) {
    return jsonResponse({ error: '校验 GitHub 用户信息失败' }, 400, request, env);
  }

  if (!parseUserList(env.ADMIN_USERS).includes(userResult.username.toLowerCase())) {
    return jsonResponse({ error: `UNAUTHORIZED:${userResult.username}` }, 403, request, env);
  }

  return jsonResponse(tokenPayload(tokenResult.data), 200, request, env);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: handleCORS(request, env) });
    }

    if (url.pathname === '/health' && request.method === 'GET') {
      return jsonResponse({ status: 'ok' }, 200, request, env);
    }

    if (url.pathname !== '/callback' && url.pathname !== '/refresh') {
      return jsonResponse({ error: 'Not Found' }, 404, request, env);
    }
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method Not Allowed' }, 405, request, env);
    }

    // 浏览器跨域来源白名单（仅允许自己的站点/本地开发地址调用）
    if (origin && !isAllowedOrigin(origin, env)) {
      return jsonResponse({ error: 'ORIGIN_NOT_ALLOWED' }, 403, request, env);
    }

    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
      return jsonResponse({ error: '服务端缺少 GitHub OAuth 密钥配置' }, 500, request, env);
    }
    if (parseUserList(env.ADMIN_USERS).length === 0) {
      return jsonResponse({ error: '服务端未配置管理员白名单（ADMIN_USERS）' }, 500, request, env);
    }

    try {
      return url.pathname === '/callback'
        ? await handleCallback(request, env)
        : await handleRefresh(request, env);
    } catch {
      return jsonResponse({ error: '服务器内部错误，请稍后重试' }, 500, request, env);
    }
  },
};
