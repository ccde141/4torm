import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        strictExecutionOrder: true,
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: 'flow-vendor',
              test: /node_modules[\\/]@xyflow[\\/]/,
              priority: 20,
            },
            {
              name: 'content-vendor',
              test: /node_modules[\\/](react-markdown|remark-|rehype-|katex|micromark|mdast-util|hast-util|unified|unist-util|vfile)/,
              priority: 15,
            },
            {
              name: 'vendor',
              test: /node_modules/,
              priority: 10,
            },
            {
              name: 'conversation-feature',
              test: /src[\\/](components[\\/]chat|engine[\\/]chat|store[\\/]chat)/,
              priority: 8,
            },
          ],
        },
      },
    },
  },
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
    // 运行中的工作区只由人手动重启：源码、配置和 Agent 产物变化均不自动刷新。
    // 仅关闭 HMR 仍会监听 tsconfig / Vite 配置；同时停用 watcher 才能避免自动重启。
    watch: null,
    hmr: false,
    ws: false,
    proxy: {
      '/api': {
        target: 'https://localhost:3001',
        changeOrigin: true,
        secure: false, // 仅开发代理：本地自签证书；浏览器直连仍需信任证书
        configure: (proxy) => {
          // SSE 长连接支持：禁用代理缓冲，防止 SSE 流被提前关闭
          proxy.on('proxyReq', (proxyReq, req) => {
            if (req.url?.includes('/events') || req.url?.includes('/tokens') || req.url?.includes('/compact') || req.url?.includes('/convection')) {
              proxyReq.setHeader('Connection', 'keep-alive');
            }
          });
          proxy.on('proxyRes', (proxyRes, _req, res) => {
            if (proxyRes.headers['content-type']?.includes('text/event-stream')) {
              // 禁用缓冲，确保 SSE 事件实时转发
              proxyRes.headers['cache-control'] = 'no-cache';
              proxyRes.headers['x-accel-buffering'] = 'no';
              // pipe() ends the browser response on EOF, but not on a torn upstream stream.
              const closeIncomplete = () => {
                if (!proxyRes.complete && !res.destroyed) res.destroy();
              };
              proxyRes.once('error', closeIncomplete);
              proxyRes.once('close', closeIncomplete);
            }
          });
        },
      },
      '/skin': {
        target: 'https://localhost:3001',
        changeOrigin: true,
        secure: false,
      },
      // 文档站由 Fastify 自托管在 /docs/;开发态经此代理,使应用内「文档」按钮在 dev/prod 都指向 /docs/
      '/docs': {
        target: 'https://localhost:3001',
        changeOrigin: true,
        secure: false,
      },
    },
  },
  plugins: [
    react(),
  ],
})
