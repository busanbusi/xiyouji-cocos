/**
 * PM2 一键启动统一工作台（单进程 / 单端口 7470）
 * 用法：pm2 start tools/portal/ecosystem.config.js && pm2 save
 *
 * 关卡搭建（原 7458）与配置管理（原 7460）已作为路由处理器并入 portal/server.js，
 * 不再单独监听端口，也不需要本地反向代理。
 */
module.exports = {
  apps: [
    {
      name: 'xiyouji-portal',
      script: './tools/portal/server.js',
      cwd: __dirname + '/../..',
      env: { PORT: 7470, NODE_ENV: 'production' },
      instances: 1, exec_mode: 'fork', autorestart: true, watch: false,
      max_memory_restart: '512M'
    }
  ]
};
