# 🔍 GitHub 仓库体检工具

输入任意公开 GitHub 仓库地址，一键分析项目健康度，以可视化图表展示 Stars、Forks、编程语言分布、社区活跃度等关键指标。可选集成 AI 智能评分。

## 🚀 快速开始

### Docker 部署（推荐）

```bash
# 构建镜像
docker build -t github-health-check .

# 运行（端口 9003）
docker run -d -p 9003:9003 --name gh-check github-health-check

# 可选：启用 GitHub Token 和 AI 评分
docker run -d -p 9003:9003 --name gh-check \
  -e GITHUB_TOKEN=ghp_xxx \
  -e AI_API_KEY=sk-xxx \
  -e AI_MODEL=gpt-4o-mini \
  github-health-check
```

### 本地运行

```bash
# 安装依赖
npm install

# 启动（默认 9003 端口）
npm start

# 或指定端口
PORT=9003 npm start
```

访问 `http://localhost:9003`

## ⚙️ 环境变量

| 变量 | 必填 | 说明 |
|------|------|------|
| `PORT` | 否 | 服务端口，默认 9003 |
| `GITHUB_TOKEN` | 否 | GitHub PAT，提升 API 限额（60→5000次/小时） |
| `AI_API_KEY` | 否 | AI API Key，开启 AI 评分功能 |
| `AI_API_URL` | 否 | AI API 地址，默认 OpenAI |
| `AI_MODEL` | 否 | AI 模型，默认 gpt-4o-mini |

## 📊 功能

- ✅ GitHub 仓库基本信息（Stars、Forks、Issues、Watchers）
- ✅ 编程语言分布饼图
- ✅ 健康度雷达图（热度/社区/维护/文档/成熟度）
- ✅ 周提交活动柱状图
- ✅ TOP 贡献者展示
- ✅ 启发式健康度评分
- 🤖 AI 深度分析（可选，需配置 API Key）

## 📁 项目结构

```
.
├── server.js          # Express 后端
├── package.json
├── public/
│   └── index.html     # 前端 SPA
├── Dockerfile
├── .env.example
└── README.md
```

## 🔧 技术栈

- **后端**: Node.js + Express
- **前端**: 原生 HTML/CSS/JS + ECharts
- **设计**: GitHub 风格暗色主题
- **部署**: Docker
