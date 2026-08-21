# Gefei Mcp

```bash
# 你的令牌
wc_mcp_e89ccad8fa97107761b862004baae439123feaefea048440

# Claude Code 一行接入
claude mcp add --transport http kd-gefei https://seo.web.cafe/kd/mcp --header "Authorization: Bearer wc_mcp_e89ccad8fa97107761b862004baae439123feaefea048440"

# Claude.ai 网页版 / Desktop（custom connector 的 URL，OAuth 两框留空）
https://seo.web.cafe/kd/mcp?token=wc_mcp_e89ccad8fa97107761b862004baae439123feaefea048440

# HTTP API 示例
curl "https://seo.web.cafe/kd/api/v1/kd?keyword=ai+photo+editor&gl=us" -H "Authorization: Bearer wc_mcp_e89ccad8fa97107761b862004baae439123feaefea048440"
```

