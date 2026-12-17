import { response, route } from '@stacksjs/router'
import { discoverLocalCloudProfiles } from './local-discovery'

/**
 * Embedded local routes served inside InfraHQ.app on 127.0.0.1.
 */
route.get('/api/desktop/status', () => response.json({
  app: 'InfraHQ',
  ok: true,
  host: 'craft-native-appkit',
  profiles: discoverLocalCloudProfiles().length,
}))

route.get('/api/desktop/discovery', () => response.json({
  data: discoverLocalCloudProfiles(),
}))
