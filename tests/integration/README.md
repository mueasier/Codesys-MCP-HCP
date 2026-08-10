# Manual HCP Works3 Integration Tests

These tests require a real HCP Works3 installation and cannot run in CI.

## Prerequisites
- HCP Works3 V1.4.0 with Scripting Addon 4.2.0.0 installed
- No other HCP Works3 instances running
- Node.js 18+

## Steps

### 1. Build the package
```bash
npm run build
```

### 2. Test persistent mode
```bash
hcp-mcp-persistent --mode persistent --verbose
```

**Verify:**
- HCP Works3 UI opens
- Console shows "CODESYS watcher is ready"
- The MCP server accepts connections

### 3. Test headless fallback
```bash
hcp-mcp-persistent --mode headless
```

### 4. Test --detect flag
```bash
hcp-mcp-persistent --detect
```

**Verify:** Lists installed HCP Works3 versions.

### 5. Ctrl+C shutdown
- Press Ctrl+C during persistent mode
- Verify HCP Works3 shuts down cleanly
