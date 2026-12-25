import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, loadAppConfig } from './env.config.js';

/** 所有服务端进程共享的只读配置模块。 */
@Global()
@Module({
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: () => loadAppConfig(),
    },
  ],
  exports: [APP_CONFIG],
})
export class AppConfigModule {}
