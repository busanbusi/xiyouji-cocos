/**
 * PM2 部署配置 · 游戏配置管理平台
 * 用法：pm2 start tools/config-server/ecosystem.config.js && pm2 save
 */
module.exports = {
  apps: [
    {
      name: 'xiyouji-config',
      script: './tools/config-server/server.js',
      cwd: __dirname + '/../..',
      interpreter: 'node',
      instances: 1,
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
        HOST: '0.0.0.0',
        PORT: 7460
        // 部署到公网务必设置 ADMIN_TOKEN，例如：ADMIN_TOKEN: '换个长随机串'
      },
      max_memory_restart: '256M',
      error_file: './logs/config-err.log',
      out_file: './logs/config-out.log',
      merge_logs: true,
      autorestart: true,
      watch: false
    }
  ]
};
