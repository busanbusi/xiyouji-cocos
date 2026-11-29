/**
 * PM2 一键启动统一工作台（三个服务）
 * 用法：pm2 start tools/portal/ecosystem.config.js && pm2 save
 */
module.exports = {
  apps: [
    {
      name: 'xiyouji-studio',
      script: './tools/level-server/server.js',
      cwd: __dirname + '/../..',
      env: { PORT: 7458, NODE_ENV: 'production' },
      instances: 1, exec_mode: 'fork', autorestart: true, watch: false,
      max_memory_restart: '512M'
    },
    {
      name: 'xiyouji-config',
      script: './tools/config-server/server.js',
      cwd: __dirname + '/../..',
      env: { PORT: 7460, NODE_ENV: 'production' },
      instances: 1, exec_mode: 'fork', autorestart: true, watch: false,
      max_memory_restart: '512M'
    },
    {
      name: 'xiyouji-portal',
      script: './tools/portal/server.js',
      cwd: __dirname + '/../..',
      env: { PORT: 7470, STUDIO_PORT: 7458, CONFIG_PORT: 7460, NODE_ENV: 'production' },
      instances: 1, exec_mode: 'fork', autorestart: true, watch: false,
      max_memory_restart: '256M'
    }
  ]
};
