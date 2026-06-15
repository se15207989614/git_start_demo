const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 9003;

// ── Config ──────────────────────────────────────────────────────────
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const AI_API_KEY = process.env.AI_API_KEY || '';
const AI_API_URL = process.env.AI_API_URL || 'https://api.openai.com/v1';
const AI_MODEL = process.env.AI_MODEL || 'gpt-4o-mini';

// ── Middleware ───────────────────────────────────────────────────────
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── In-memory cache (TTL: 10 minutes) ───────────────────────────────
const cache = new Map();
const CACHE_TTL = 10 * 60 * 1000;

function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL) { cache.delete(key); return null; }
  return entry.data;
}

function setCache(key, data) {
  cache.set(key, { data, ts: Date.now() });
}

// ── GitHub API helpers ───────────────────────────────────────────────
const GH_HEADERS = {
  'Accept': 'application/vnd.github.v3+json',
  'User-Agent': 'github-health-check/1.0',
};
if (GITHUB_TOKEN) {
  GH_HEADERS['Authorization'] = `Bearer ${GITHUB_TOKEN}`;
}

async function ghFetch(url) {
  const res = await fetch(url, { headers: GH_HEADERS });
  if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
    const resetAt = new Date((+res.headers.get('x-ratelimit-reset') || 0) * 1000);
    throw new Error(`GitHub API 限流，请等待至 ${resetAt.toLocaleString('zh-CN')} 或设置 GITHUB_TOKEN`);
  }
  if (res.status === 404) throw new Error('仓库不存在或为私有仓库');
  if (!res.ok) throw new Error(`GitHub API 错误: ${res.status} ${res.statusText}`);
  return res.json();
}

// ── Analysis ─────────────────────────────────────────────────────────
async function analyzeRepo(owner, repo) {
  const key = `${owner}/${repo}`;
  const cached = getCached(key);
  if (cached) return cached;

  // Parallel fetch all data
  const [basic, languages, contributors, releases] = await Promise.all([
    ghFetch(`https://api.github.com/repos/${owner}/${repo}`),
    ghFetch(`https://api.github.com/repos/${owner}/${repo}/languages`),
    ghFetch(`https://api.github.com/repos/${owner}/${repo}/contributors?per_page=10`),
    ghFetch(`https://api.github.com/repos/${owner}/${repo}/releases?per_page=10`),
  ]);

  // Commit activity (might return 202, handle gracefully)
  let commitActivity = [];
  try {
    commitActivity = await ghFetch(
      `https://api.github.com/repos/${owner}/${repo}/stats/commit_activity`
    );
    // GitHub stats API may return 202 (empty object) while computing
    if (!Array.isArray(commitActivity)) commitActivity = [];
  } catch {
    commitActivity = [];
  }

  // README check
  let hasReadme = false;
  try {
    await ghFetch(`https://api.github.com/repos/${owner}/${repo}/readme`);
    hasReadme = true;
  } catch {
    hasReadme = false;
  }

  // License check
  let hasLicense = false;
  try {
    await ghFetch(`https://api.github.com/repos/${owner}/${repo}/license`);
    hasLicense = true;
  } catch {
    hasLicense = false;
  }

  // Process language data
  const langTotal = Object.values(languages).reduce((s, v) => s + v, 0) || 1;
  const langDistribution = Object.entries(languages)
    .map(([name, bytes]) => ({
      name,
      bytes,
      percentage: Math.round((bytes / langTotal) * 1000) / 10,
    }))
    .sort((a, b) => b.bytes - a.bytes);

  // Process commit activity → weekly data
  const weeklyCommits = commitActivity.map(w => ({
    week: new Date(w.week * 1000).toISOString().slice(0, 10),
    total: w.total,
  }));

  // Compute health score (heuristic)
  const healthScore = computeHealthScore({
    stars: basic.stargazers_count,
    forks: basic.forks_count,
    openIssues: basic.open_issues_count,
    contributors: Array.isArray(contributors) ? contributors.length : 0,
    hasReadme,
    hasLicense,
    hasReleases: Array.isArray(releases) && releases.length > 0,
    updatedAt: basic.updated_at,
    createdAt: basic.created_at,
    hasTopics: (basic.topics || []).length > 0,
    description: basic.description,
  });

  const result = {
    owner,
    repo,
    fullName: basic.full_name,
    description: basic.description || '',
    url: basic.html_url,
    stars: basic.stargazers_count,
    forks: basic.forks_count,
    openIssues: basic.open_issues_count,
    watchers: basic.watchers_count,
    defaultBranch: basic.default_branch,
    createdAt: basic.created_at,
    updatedAt: basic.updated_at,
    pushedAt: basic.pushed_at,
    language: basic.language,
    topics: basic.topics || [],
    license: basic.license?.spdx_id || (hasLicense ? 'Custom' : 'None'),
    hasReadme,
    hasLicense,
    langDistribution,
    contributors: Array.isArray(contributors)
      ? contributors.map(c => ({ login: c.login, avatar: c.avatar_url, contributions: c.contributions }))
      : [],
    releases: Array.isArray(releases)
      ? releases.map(r => ({ tag: r.tag_name, name: r.name, published: r.published_at }))
      : [],
    weeklyCommits,
    healthScore,
  };

  setCache(key, result);
  return result;
}

function computeHealthScore(data) {
  const scores = {
    popularity: 0,      // stars, forks
    community: 0,       // contributors
    maintenance: 0,     // recent updates
    documentation: 0,   // readme, description, topics
    maturity: 0,        // license, releases
  };

  // Popularity (0-30): stars + forks
  const starScore = Math.min(data.stars / 100, 20);
  const forkScore = Math.min(data.forks / 50, 10);
  scores.popularity = Math.round(starScore + forkScore);

  // Community (0-20): contributors
  const contribScore = Math.min(data.contributors * 4, 20);
  scores.community = Math.round(contribScore);

  // Maintenance (0-20): recent activity
  const daysSinceUpdate = (Date.now() - new Date(data.updatedAt).getTime()) / 86400000;
  const updateScore = daysSinceUpdate < 30 ? 20
    : daysSinceUpdate < 90 ? 15
    : daysSinceUpdate < 180 ? 10
    : daysSinceUpdate < 365 ? 5 : 0;
  scores.maintenance = updateScore;

  // Documentation (0-15)
  let docScore = 0;
  if (data.description) docScore += 5;
  if (data.hasReadme) docScore += 5;
  if (data.hasTopics) docScore += 5;
  scores.documentation = docScore;

  // Maturity (0-15)
  let matScore = 0;
  if (data.hasLicense) matScore += 5;
  if (data.hasReleases) matScore += 5;
  const daysSinceCreate = (Date.now() - new Date(data.createdAt).getTime()) / 86400000;
  if (daysSinceCreate > 180) matScore += 5;
  scores.maturity = matScore;

  const total = scores.popularity + scores.community + scores.maintenance + scores.documentation + scores.maturity;
  const grade = total >= 85 ? 'A+' : total >= 75 ? 'A' : total >= 65 ? 'B+' : total >= 55 ? 'B' : total >= 40 ? 'C' : 'D';

  return {
    total: Math.min(total, 100),
    grade,
    dimensions: scores,
    details: {
      stars: data.stars,
      forks: data.forks,
      contributors: data.contributors,
      lastUpdated: data.updatedAt,
      hasReadme: data.hasReadme,
      hasLicense: data.hasLicense,
    },
    isAI: false,
  };
}

// ── AI Scoring ───────────────────────────────────────────────────────
async function aiScore(repoData) {
  if (!AI_API_KEY) return null;

  const prompt = `你是一个专业的 GitHub 项目评估专家。请根据以下项目信息给出评分和分析。

项目信息：
- 名称: ${repoData.fullName}
- 描述: ${repoData.description || '无'}
- ⭐ Stars: ${repoData.stars}
- 🍴 Forks: ${repoData.forks}
- 📝 Open Issues: ${repoData.openIssues}
- 👥 贡献者数: ${repoData.contributors.length}
- 🔧 主要语言: ${repoData.language || '未知'}
- 📋 语言分布: ${repoData.langDistribution.slice(0, 5).map(l => `${l.name}(${l.percentage}%)`).join(', ')}
- 🏷️ 主题标签: ${repoData.topics.join(', ') || '无'}
- 📄 License: ${repoData.license}
- 📖 README: ${repoData.hasReadme ? '有' : '无'}
- 📅 创建时间: ${repoData.createdAt}
- 🔄 最后更新: ${repoData.updatedAt}
- 📦 Releases: ${repoData.releases.length} 个

请以 JSON 格式返回评分结果（不要包含 markdown 代码块标记）：
{
  "total": 数字(0-100),
  "grade": "字母等级(A+, A, B+, B, C, D)",
  "summary": "一句话总结",
  "dimensions": {
    "codeQuality": {"score": 数字(0-100), "comment": "代码质量评价"},
    "community": {"score": 数字(0-100), "comment": "社区活跃度评价"},
    "documentation": {"score": 数字(0-100), "comment": "文档完整性评价"},
    "maintenance": {"score": 数字(0-100), "comment": "维护状态评价"},
    "innovation": {"score": 数字(0-100), "comment": "创新性评价"}
  },
  "pros": ["优点1", "优点2", "优点3"],
  "cons": ["不足1", "不足2"]
}`;

  try {
    const res = await fetch(`${AI_API_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${AI_API_KEY}`,
      },
      body: JSON.stringify({
        model: AI_MODEL,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3,
        max_tokens: 1000,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error('AI API error:', res.status, errText.slice(0, 200));
      return null;
    }

    const data = await res.json();
    const content = data.choices?.[0]?.message?.content;
    if (!content) return null;

    // Parse JSON from response (strip potential code fences)
    const jsonStr = content.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
    const parsed = JSON.parse(jsonStr);
    return { ...parsed, isAI: true };
  } catch (e) {
    console.error('AI scoring failed:', e.message);
    return null;
  }
}

// ── Routes ───────────────────────────────────────────────────────────

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', aiAvailable: !!AI_API_KEY });
});

// Analyze endpoint
app.post('/api/analyze', async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: '请提供 GitHub 仓库 URL' });

    // Parse GitHub URL
    const match = url.match(/github\.com\/([^/]+)\/([^/\s?#]+)/);
    if (!match) return res.status(400).json({ error: '无效的 GitHub 仓库 URL' });

    const owner = match[1];
    const repo = match[2].replace(/\.git$/, '');

    // Validate
    if (!owner || !repo) return res.status(400).json({ error: '无法解析仓库信息' });

    const repoData = await analyzeRepo(owner, repo);

    // AI scoring (async, don't block)
    let aiResult = null;
    if (AI_API_KEY) {
      try {
        aiResult = await aiScore(repoData);
      } catch {
        // AI scoring failed, continue with heuristic only
      }
    }

    res.json({
      ...repoData,
      aiScore: aiResult,
    });
  } catch (e) {
    console.error('Analysis error:', e.message);
    const status = e.message.includes('限流') ? 429
      : e.message.includes('不存在') ? 404 : 500;
    res.status(status).json({ error: e.message });
  }
});

// ── Start ────────────────────────────────────────────────────────────
app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 GitHub 仓库体检工具已启动: http://0.0.0.0:${PORT}`);
  console.log(`🔑 GitHub Token: ${GITHUB_TOKEN ? '已设置' : '未设置 (限制 60次/小时)'}`);
  console.log(`🤖 AI 评分: ${AI_API_KEY ? '已启用' : '未启用 (设置 AI_API_KEY 开启)'}`);
});
