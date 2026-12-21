module.exports = {
  apps: [
    {
      name: 'sound-sticker-bot',
      script: 'bot.mjs',
      cwd: __dirname,
      autorestart: true,
      restart_delay: 5000,
      max_restarts: 20,
      min_uptime: 10000,
      error_file: './logs/error.log',
      out_file: './logs/out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
    },
  ],
}
