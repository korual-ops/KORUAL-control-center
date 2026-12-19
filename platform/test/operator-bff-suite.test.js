/* 운영자 BFF·멱등성·보안 경계 테스트를 플랫폼 커버리지 게이트에 연결한다.
 *
 * Vercel 빌드는 rootDirectory=platform 이라 platform/test/*.test.js만 실행한다.
 * 저장소 루트 test/의 운영자 라우터·세션·정책·감사·레이트리밋·멱등 테스트는
 * 루트 `npm test`에서만 돌아서, 플랫폼 게이트(Node 24)의 라인/브랜치 커버리지가
 * 90%/75% 아래로 떨어졌다. 실제 테스트를 복제하지 않고 그대로 불러와 같은
 * 프로세스에서 실행한다. 각 파일은 import.meta.url 기준 경로를 쓰며, 파일을
 * 직접 읽는 테스트(operator-bundle, security-boundary)는 저장소 루트 기준으로
 * 경로를 계산한다.
 */
import '../../test/operator-api.test.js';
import '../../test/operator-audit.test.js';
import '../../test/operator-b2b-quote-reply.test.js';
import '../../test/operator-bundle.test.js';
import '../../test/operator-console-api.test.js';
import '../../test/operator-gateway.test.js';
import '../../test/operator-orders.test.js';
import '../../test/operator-origin.test.js';
import '../../test/operator-policy.test.js';
import '../../test/operator-rate-limit-shared.test.js';
import '../../test/operator-rate-limit.test.js';
import '../../test/operator-sale-ui-integration.test.js';
import '../../test/operator-serverless.test.js';
import '../../test/operator-service-identity.test.js';
import '../../test/operator-session.test.js';
import '../../test/idempotency.test.js';
import '../../test/cc-bff-login.test.js';
import '../../test/security-boundary.test.js';
