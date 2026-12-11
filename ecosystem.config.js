module.exports = {
  apps: [
    {
      name: 'label-dashboard-api',
      cwd: './src_new/label-dashboard-api',
      script: 'node_modules/.bin/tsx',
      args: 'src/app.ts',
      interpreter: 'none',
      env_production: {
        NODE_ENV: 'production',
      },
      // In production, build first and run compiled JS:
      // script: 'dist/app.js',
      // interpreter: 'node',
      watch: false,
      max_memory_restart: '1G',
      error_file: '../../logs/api-error.log',
      out_file: '../../logs/api-out.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    },
    {
      name: 'ai-chat-service',
      cwd: './src_new/ai-chat-service',
      script: 'dist/index.js',
      interpreter: 'node',
      env: {
        PORT: 4010,
        NODE_ENV: 'production',
        API_BASE_URL: 'http://localhost:3000/api',
      },
      watch: false,
      max_memory_restart: '512M',
      error_file: '../../logs/ai-chat-error.log',
      out_file: '../../logs/ai-chat-out.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    },
  ],
};
