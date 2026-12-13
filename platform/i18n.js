(()=>{
  const STORAGE_KEY='korual-language-v1';
  const supported=['ko','en','ja','zh','vi'];
  const codeLabel={ko:'KO',en:'EN',ja:'JA',zh:'中文',vi:'VI'};

  const T={
    ko:{
      languageTitle:'언어 선택',languageNote:'선택한 언어는 이 기기에 저장됩니다.',
      homeHero:'필요한 서비스를\n더 빠르게.',homeDesc:'AI가 요청을 이해하고 필요한 서비스 묶음과 비교 기준을 정리합니다.',ask:'무엇이 필요하세요?',
      quick:'바로 시작',all:'전체 보기',moving:'이사',cleaning:'청소',internet:'인터넷',travel:'여행',compareQuote:'견적 비교',fastMatch:'빠른 매칭',installCompare:'설치 비교',journey:'여정 연결',
      smartFlow:'한 번에 연결',request:'요청',match:'매칭',compare:'비교',booking:'예약',flowDesc:'입력은 한 번만. 조건 분석부터 견적 비교와 예약까지 같은 흐름에서 이어집니다.',
      forYou:'다음 추천',noRequest:'아직 요청이 없어요',tryService:'필요한 서비스를 입력해보세요.',recentHelp:'최근 요청을 기반으로 다음 행동을 여기에 추천합니다.',
      matchTitle:'조건을 말하면\n요청을 정리합니다.',matchDesc:'키워드 기반으로 요청을 분류합니다. 서비스와 조건을 입력하세요.',matchPlaceholder:'예: 다음 달에 34평 아파트로 이사해. 입주청소랑 인터넷 설치도 같이 비교해줘.',natural:'자연어 요청 가능',analyze:'분석하기',
      promptMove:'이사 + 청소',promptAir:'에어컨',promptTravel:'여행',
      controlTitle:'추천 기준을 직접 정하세요.',balanced:'균형',price:'가격',trust:'신뢰',speed:'속도',verifiedOnly:'검증 업체만',excludeUnverified:'미검증 파트너 제외',budgetCap:'예산 상한',optional:'선택 사항',noLimit:'제한 없음',won:'원',controlNote:'KORUAL AI는 후보를 정리하지만 최종 선택과 예약은 사용자가 직접 승인합니다.',
      waiting:'요청을 기다리는 중',detectService:'서비스 감지',structure:'조건 구조화',criteria:'비교 기준',service:'서비스',priority:'우선순위',next:'다음 단계',priceTrust:'가격 + 신뢰',threeQuotes:'3개 견적 비교',goQuotes:'견적 비교로 이동',
      quotesTitle:'가격만 말고\n신뢰까지 비교.',quotesDesc:'요청을 분석하면 맞춤 견적 비교가 시작됩니다.',aiRecommend:'AI 추천',lowPrice:'낮은 가격',trustLevel:'신뢰도',verified:'검증',estimated:'예상 견적',reviews:'후기',response:'응답',cancel:'취소',selectQuote:'이 견적 선택',selectRecommended:'추천 견적 선택',selectPrompt:'견적을 선택하세요',
      bookingTitle:'예약과 진행상태를\n한눈에.',bookingDesc:'요청부터 완료, 후기, 다음 추천까지 이어집니다.',noBooking:'아직 예약이 없습니다.',noBookingDesc:'견적을 선택하고 예약 요청을 저장하면 여기에 표시됩니다.',findService:'서비스 찾기',received:'접수됨',bookingRequest:'예약 요청',requestSaved:'요청이 저장되었습니다.',providerCheck:'업체 확인',providerStage:'파트너 확인 단계',serviceComplete:'서비스 완료',reviewAfter:'완료 후 후기를 남길 수 있습니다.',viewQuotes:'견적 다시 보기',completeDemo:'완료 시뮬레이션',repeatTitle:'다음 필요를 미리 준비',repeatDesc:'거래가 쌓이면 주기와 연관성을 바탕으로 다음 서비스를 추천합니다.',
      servicesTitle:'KORUAL\n서비스 맵.',servicesDesc:'하나의 계정과 데이터 흐름 위에 카테고리를 확장합니다.',lifeService:'생활 서비스',lifeDesc:'이사 · 청소 · 설치 · 인터넷',travelDesc:'항공 · 숙박 · 공항 이동',commerceDesc:'상품 · 주문 · 공급처 · 배송',aiDesc:'조건 분석 · 추천 · 자동화',
      myDesc:'요청, 예약, 설정을 한 곳에서 관리합니다.',requests:'요청',bookings:'예약',completed:'완료',aiScope:'AI가 할 수 있는 범위',serviceAnalysis:'서비스 분석',serviceAnalysisDesc:'요청 조건을 구조화',candidateRecommend:'후보 추천',candidateRecommendDesc:'가격·신뢰·속도 비교',autoPay:'자동 결제',autoPayDesc:'현재 허용하지 않음',changeCriteria:'추천 기준 변경',theme:'화면 테마',themeDesc:'라이트 / 다크 모드',platformStatus:'플랫폼 상태',platformStatusDesc:'Railway · GitHub · Health',reset:'베타 데이터 초기화',resetDesc:'로컬 요청·예약 상태 삭제',
      trustTitle:'파트너 신뢰 정보',trustReason:'추천 근거를 확인할 수 있습니다.',identityVerify:'본인/업체 검증',userRating:'이용자 평점',reviewCount:'리뷰 수',avgResponse:'평균 응답',completedJobs:'완료 건수',expectedPrice:'예상 가격',recommendRule:'추천 원칙',recommendRuleDesc:'Trust Score는 검증 상태·평점·리뷰·응답성과 운영 데이터를 바탕으로 비교용으로 표시합니다. 베타 파트너 데이터이며, 결제나 예약을 자동 승인하지 않습니다.',confirm:'확인',
      bookingInfo:'예약 정보 입력',selectedService:'선택 서비스',selectedQuote:'선택 견적',name:'이름',namePlaceholder:'예약자 이름',phone:'연락처',region:'서비스 지역',regionPlaceholder:'예: 인천 영종도',desiredDate:'희망일',bookingNote:'베타 예약 정보는 KORUAL Supabase에 저장됩니다. 결제는 아직 발생하지 않습니다.',saveBooking:'예약 요청 저장',
      home:'홈',aiMatch:'AI매칭',quote:'견적',profile:'내정보',
      metaConnect:'서비스가 하나의 공간에서 연결됩니다.',tapNode:'노드를 눌러 바로 이동'
    },
    en:{
      languageTitle:'Choose language',languageNote:'Your language choice is saved on this device.',
      homeHero:'Find the service you need\nfaster.',homeDesc:'AI understands your request and organizes service bundles and comparison criteria.',ask:'What do you need?',
      quick:'Quick start',all:'View all',moving:'Moving',cleaning:'Cleaning',internet:'Internet',travel:'Travel',compareQuote:'Compare quotes',fastMatch:'Quick match',installCompare:'Compare setup',journey:'Plan journey',
      smartFlow:'One connected flow',request:'Request',match:'Match',compare:'Compare',booking:'Booking',flowDesc:'Enter it once. Analysis, quote comparison, and booking stay in one flow.',
      forYou:'For you',noRequest:'No request yet',tryService:'Tell us what service you need.',recentHelp:'Your next action will be suggested here based on recent requests.',
      matchTitle:'Tell us your needs.\nAI organizes them.',matchDesc:'Use natural language instead of a complicated form.',matchPlaceholder:'Example: I am moving next month. Compare moving, move-in cleaning, and internet setup together.',natural:'Natural language supported',analyze:'Analyze',
      promptMove:'Move + cleaning',promptAir:'Air conditioner',promptTravel:'Travel',
      controlTitle:'Choose how recommendations are ranked.',balanced:'Balanced',price:'Price',trust:'Trust',speed:'Speed',verifiedOnly:'Verified only',excludeUnverified:'Exclude unverified partners',budgetCap:'Budget cap',optional:'Optional',noLimit:'No limit',won:'KRW',controlNote:'KORUAL AI organizes candidates, but you approve the final choice and booking.',
      waiting:'Waiting for your request',detectService:'Detect services',structure:'Structure needs',criteria:'Compare criteria',service:'Service',priority:'Priority',next:'Next step',priceTrust:'Price + trust',threeQuotes:'Compare 3 quotes',goQuotes:'Go to quote comparison',
      quotesTitle:'Compare more than price.\nCompare trust.',quotesDesc:'Analyze a request to start personalized quote comparison.',aiRecommend:'AI recommended',lowPrice:'Lowest price',trustLevel:'Trust score',verified:'Verified',estimated:'Estimated quote',reviews:'Reviews',response:'Response',cancel:'Cancellation',selectQuote:'Select this quote',selectRecommended:'Select recommended quote',selectPrompt:'Choose a quote',
      bookingTitle:'Track bookings\nand progress.',bookingDesc:'From request to completion, review, and next recommendation.',noBooking:'No bookings yet.',noBookingDesc:'Choose a quote and save a booking request to see it here.',findService:'Find a service',received:'Received',bookingRequest:'Booking request',requestSaved:'Your request has been saved.',providerCheck:'Provider review',providerStage:'Waiting for partner confirmation',serviceComplete:'Service complete',reviewAfter:'Leave a review after completion.',viewQuotes:'View quotes again',completeDemo:'Simulate completion',repeatTitle:'Prepare for what comes next',repeatDesc:'As transactions accumulate, KORUAL recommends related services at the right time.',
      servicesTitle:'KORUAL\nService Map.',servicesDesc:'Expand categories on one account and shared data flow.',lifeService:'Daily services',lifeDesc:'Moving · Cleaning · Setup · Internet',travelDesc:'Flights · Hotels · Airport transfer',commerceDesc:'Products · Orders · Suppliers · Delivery',aiDesc:'Analysis · Recommendations · Automation',
      myDesc:'Manage requests, bookings, and settings in one place.',requests:'Requests',bookings:'Bookings',completed:'Completed',aiScope:'What AI is allowed to do',serviceAnalysis:'Service analysis',serviceAnalysisDesc:'Structure request conditions',candidateRecommend:'Candidate recommendations',candidateRecommendDesc:'Compare price, trust, and speed',autoPay:'Automatic payment',autoPayDesc:'Not allowed currently',changeCriteria:'Change recommendation criteria',theme:'Display theme',themeDesc:'Light / Dark mode',platformStatus:'Platform status',platformStatusDesc:'Railway · GitHub · Health',reset:'Reset beta data',resetDesc:'Clear local request and booking state',
      trustTitle:'Partner Trust Passport',trustReason:'Review why this partner was recommended.',identityVerify:'Identity / business verification',userRating:'User rating',reviewCount:'Reviews',avgResponse:'Average response',completedJobs:'Completed jobs',expectedPrice:'Estimated price',recommendRule:'Recommendation rules',recommendRuleDesc:'Trust Score is shown for comparison using verification, ratings, reviews, response time, and operating data. This is beta partner data and does not auto-approve payment or booking.',confirm:'Done',
      bookingInfo:'Booking details',selectedService:'Selected service',selectedQuote:'Selected quote',name:'Name',namePlaceholder:'Booking name',phone:'Phone',region:'Service area',regionPlaceholder:'e.g. Incheon, Yeongjong',desiredDate:'Preferred date',bookingNote:'Beta booking information is stored in KORUAL Supabase. No payment is charged yet.',saveBooking:'Save booking request',
      home:'Home',aiMatch:'AI Match',quote:'Quotes',profile:'Profile',
      metaConnect:'Services connect in one shared space.',tapNode:'Tap a node to enter'
    },
    ja:{
      languageTitle:'言語を選択',languageNote:'選択した言語はこの端末に保存されます。',
      homeHero:'必要なサービスを\nもっと速く。',homeDesc:'AIが依頼内容を理解し、必要なサービスと比較基準を整理します。',ask:'何が必要ですか？',
      quick:'クイックスタート',all:'すべて見る',moving:'引越し',cleaning:'清掃',internet:'インターネット',travel:'旅行',compareQuote:'見積比較',fastMatch:'高速マッチング',installCompare:'設置比較',journey:'旅程連携',
      smartFlow:'一つの流れで完結',request:'依頼',match:'マッチング',compare:'比較',booking:'予約',flowDesc:'入力は一度だけ。条件分析から見積比較、予約まで同じ流れで進みます。',
      forYou:'おすすめ',noRequest:'まだ依頼がありません',tryService:'必要なサービスを入力してください。',recentHelp:'最近の依頼をもとに次の行動を提案します。',
      matchTitle:'条件を伝えると\nAIが整理します。',matchDesc:'複雑なフォームではなく自然な言葉で入力できます。',matchPlaceholder:'例：来月引越します。入居清掃とインターネット設置も一緒に比較してください。',natural:'自然言語で入力可能',analyze:'分析する',
      promptMove:'引越し + 清掃',promptAir:'エアコン',promptTravel:'旅行',
      controlTitle:'おすすめ基準を自分で設定できます。',balanced:'バランス',price:'価格',trust:'信頼',speed:'速度',verifiedOnly:'認証業者のみ',excludeUnverified:'未認証パートナーを除外',budgetCap:'予算上限',optional:'任意',noLimit:'上限なし',won:'ウォン',controlNote:'KORUAL AIは候補を整理しますが、最終選択と予約はユーザーが承認します。',
      waiting:'依頼を待っています',detectService:'サービス検出',structure:'条件整理',criteria:'比較基準',service:'サービス',priority:'優先順位',next:'次のステップ',priceTrust:'価格 + 信頼',threeQuotes:'3件の見積を比較',goQuotes:'見積比較へ',
      quotesTitle:'価格だけでなく\n信頼も比較。',quotesDesc:'依頼を分析すると、条件に合った見積比較が始まります。',aiRecommend:'AIおすすめ',lowPrice:'低価格',trustLevel:'信頼度',verified:'認証済み',estimated:'見積目安',reviews:'レビュー',response:'応答',cancel:'キャンセル',selectQuote:'この見積を選択',selectRecommended:'おすすめを選択',selectPrompt:'見積を選択してください',
      bookingTitle:'予約と進行状況を\nひと目で。',bookingDesc:'依頼から完了、レビュー、次のおすすめまでつながります。',noBooking:'予約はまだありません。',noBookingDesc:'見積を選び予約依頼を保存するとここに表示されます。',findService:'サービスを探す',received:'受付済み',bookingRequest:'予約依頼',requestSaved:'依頼が保存されました。',providerCheck:'業者確認',providerStage:'パートナー確認中',serviceComplete:'サービス完了',reviewAfter:'完了後にレビューできます。',viewQuotes:'見積を再確認',completeDemo:'完了をシミュレート',repeatTitle:'次の必要に備える',repeatDesc:'取引履歴をもとに関連サービスを適切な時期に提案します。',
      servicesTitle:'KORUAL\nサービスマップ。',servicesDesc:'一つのアカウントとデータフロー上でカテゴリを拡張します。',lifeService:'生活サービス',lifeDesc:'引越し · 清掃 · 設置 · インターネット',travelDesc:'航空 · 宿泊 · 空港移動',commerceDesc:'商品 · 注文 · 仕入先 · 配送',aiDesc:'条件分析 · おすすめ · 自動化',
      myDesc:'依頼、予約、設定を一か所で管理します。',requests:'依頼',bookings:'予約',completed:'完了',aiScope:'AIに許可する範囲',serviceAnalysis:'サービス分析',serviceAnalysisDesc:'依頼条件を整理',candidateRecommend:'候補の提案',candidateRecommendDesc:'価格・信頼・速度を比較',autoPay:'自動決済',autoPayDesc:'現在は許可していません',changeCriteria:'おすすめ基準を変更',theme:'表示テーマ',themeDesc:'ライト / ダーク',platformStatus:'プラットフォーム状態',platformStatusDesc:'Railway · GitHub · Health',reset:'ベータデータ初期化',resetDesc:'端末内の依頼・予約状態を削除',
      trustTitle:'パートナー信頼情報',trustReason:'おすすめ理由を確認できます。',identityVerify:'本人/事業者認証',userRating:'利用者評価',reviewCount:'レビュー数',avgResponse:'平均応答',completedJobs:'完了件数',expectedPrice:'見積価格',recommendRule:'おすすめ基準',recommendRuleDesc:'Trust Scoreは認証状態、評価、レビュー、応答性、運用データをもとに比較用として表示します。ベータ用データで、決済や予約を自動承認しません。',confirm:'確認',
      bookingInfo:'予約情報入力',selectedService:'選択サービス',selectedQuote:'選択見積',name:'名前',namePlaceholder:'予約者名',phone:'連絡先',region:'サービス地域',regionPlaceholder:'例：仁川 永宗島',desiredDate:'希望日',bookingNote:'ベータ予約情報はKORUAL Supabaseに保存されます。まだ決済は発生しません。',saveBooking:'予約依頼を保存',
      home:'ホーム',aiMatch:'AIマッチ',quote:'見積',profile:'マイページ',
      metaConnect:'サービスが一つの空間でつながります。',tapNode:'ノードをタップして移動'
    },
    zh:{
      languageTitle:'选择语言',languageNote:'所选语言将保存在此设备上。',
      homeHero:'更快找到\n你需要的服务。',homeDesc:'AI理解你的需求，并整理服务组合和比较标准。',ask:'你需要什么服务？',
      quick:'快速开始',all:'查看全部',moving:'搬家',cleaning:'清洁',internet:'宽带',travel:'旅行',compareQuote:'比较报价',fastMatch:'快速匹配',installCompare:'安装比较',journey:'行程连接',
      smartFlow:'一次连接全部流程',request:'需求',match:'匹配',compare:'比较',booking:'预约',flowDesc:'只需输入一次，从条件分析、报价比较到预约都在同一流程完成。',
      forYou:'为你推荐',noRequest:'暂无需求',tryService:'输入你需要的服务。',recentHelp:'我们会根据最近的需求在这里推荐下一步。',
      matchTitle:'说出你的条件，\nAI来整理。',matchDesc:'无需复杂表单，直接用自然语言输入。',matchPlaceholder:'例如：我下个月搬家，请一起比较搬家、入住清洁和宽带安装。',natural:'支持自然语言',analyze:'开始分析',
      promptMove:'搬家 + 清洁',promptAir:'空调',promptTravel:'旅行',
      controlTitle:'自行设置推荐优先级。',balanced:'均衡',price:'价格',trust:'信任',speed:'速度',verifiedOnly:'仅认证商家',excludeUnverified:'排除未认证伙伴',budgetCap:'预算上限',optional:'可选',noLimit:'不限',won:'韩元',controlNote:'KORUAL AI负责整理候选，但最终选择和预约由你确认。',
      waiting:'等待你的需求',detectService:'识别服务',structure:'整理条件',criteria:'比较标准',service:'服务',priority:'优先级',next:'下一步',priceTrust:'价格 + 信任',threeQuotes:'比较3个报价',goQuotes:'前往报价比较',
      quotesTitle:'不只比较价格，\n也比较信任。',quotesDesc:'分析需求后即可开始个性化报价比较。',aiRecommend:'AI推荐',lowPrice:'低价优先',trustLevel:'信任度',verified:'已认证',estimated:'预计报价',reviews:'评价',response:'响应',cancel:'取消',selectQuote:'选择此报价',selectRecommended:'选择推荐报价',selectPrompt:'请选择报价',
      bookingTitle:'预约和进度\n一目了然。',bookingDesc:'从需求到完成、评价和下一次推荐全部连接。',noBooking:'暂无预约。',noBookingDesc:'选择报价并保存预约后会显示在这里。',findService:'查找服务',received:'已受理',bookingRequest:'预约请求',requestSaved:'请求已保存。',providerCheck:'商家确认',providerStage:'等待伙伴确认',serviceComplete:'服务完成',reviewAfter:'完成后可以评价。',viewQuotes:'重新查看报价',completeDemo:'模拟完成',repeatTitle:'提前准备下一次需求',repeatDesc:'随着交易积累，系统会在合适时间推荐相关服务。',
      servicesTitle:'KORUAL\n服务地图。',servicesDesc:'在一个账户和数据流上扩展不同服务类别。',lifeService:'生活服务',lifeDesc:'搬家 · 清洁 · 安装 · 宽带',travelDesc:'机票 · 酒店 · 机场交通',commerceDesc:'商品 · 订单 · 供应商 · 配送',aiDesc:'条件分析 · 推荐 · 自动化',
      myDesc:'在一个地方管理需求、预约和设置。',requests:'需求',bookings:'预约',completed:'已完成',aiScope:'AI可执行的范围',serviceAnalysis:'服务分析',serviceAnalysisDesc:'整理需求条件',candidateRecommend:'候选推荐',candidateRecommendDesc:'比较价格、信任和速度',autoPay:'自动支付',autoPayDesc:'目前未开放',changeCriteria:'修改推荐标准',theme:'显示主题',themeDesc:'浅色 / 深色',platformStatus:'平台状态',platformStatusDesc:'Railway · GitHub · Health',reset:'重置Beta数据',resetDesc:'清除本机需求和预约状态',
      trustTitle:'伙伴信任信息',trustReason:'查看此伙伴被推荐的原因。',identityVerify:'身份/商家认证',userRating:'用户评分',reviewCount:'评价数量',avgResponse:'平均响应',completedJobs:'完成订单',expectedPrice:'预计价格',recommendRule:'推荐原则',recommendRuleDesc:'Trust Score基于认证状态、评分、评价、响应速度和运营数据用于比较。当前为Beta伙伴数据，不会自动批准支付或预约。',confirm:'确认',
      bookingInfo:'填写预约信息',selectedService:'已选服务',selectedQuote:'已选报价',name:'姓名',namePlaceholder:'预约人姓名',phone:'联系电话',region:'服务地区',regionPlaceholder:'例如：仁川 永宗岛',desiredDate:'期望日期',bookingNote:'Beta预约信息将保存至KORUAL Supabase，目前不会产生付款。',saveBooking:'保存预约请求',
      home:'首页',aiMatch:'AI匹配',quote:'报价',profile:'我的',
      metaConnect:'所有服务在同一空间连接。',tapNode:'点击节点进入'
    },
    vi:{
      languageTitle:'Chọn ngôn ngữ',languageNote:'Ngôn ngữ đã chọn sẽ được lưu trên thiết bị này.',
      homeHero:'Tìm dịch vụ bạn cần\nnhanh hơn.',homeDesc:'AI hiểu yêu cầu và sắp xếp gói dịch vụ cùng tiêu chí so sánh.',ask:'Bạn cần dịch vụ gì?',
      quick:'Bắt đầu nhanh',all:'Xem tất cả',moving:'Chuyển nhà',cleaning:'Vệ sinh',internet:'Internet',travel:'Du lịch',compareQuote:'So sánh báo giá',fastMatch:'Ghép nhanh',installCompare:'So sánh lắp đặt',journey:'Kết nối hành trình',
      smartFlow:'Một quy trình liền mạch',request:'Yêu cầu',match:'Ghép',compare:'So sánh',booking:'Đặt lịch',flowDesc:'Chỉ nhập một lần. Phân tích, so sánh báo giá và đặt lịch diễn ra trong cùng một luồng.',
      forYou:'Dành cho bạn',noRequest:'Chưa có yêu cầu',tryService:'Hãy nhập dịch vụ bạn cần.',recentHelp:'Bước tiếp theo sẽ được đề xuất dựa trên các yêu cầu gần đây.',
      matchTitle:'Nói điều bạn cần,\nAI sẽ sắp xếp.',matchDesc:'Nhập bằng ngôn ngữ tự nhiên thay vì biểu mẫu phức tạp.',matchPlaceholder:'Ví dụ: Tháng sau tôi chuyển nhà. Hãy so sánh chuyển nhà, vệ sinh và lắp Internet cùng lúc.',natural:'Hỗ trợ ngôn ngữ tự nhiên',analyze:'Phân tích',
      promptMove:'Chuyển nhà + vệ sinh',promptAir:'Điều hòa',promptTravel:'Du lịch',
      controlTitle:'Tự chọn tiêu chí ưu tiên.',balanced:'Cân bằng',price:'Giá',trust:'Uy tín',speed:'Tốc độ',verifiedOnly:'Chỉ đối tác đã xác minh',excludeUnverified:'Loại đối tác chưa xác minh',budgetCap:'Giới hạn ngân sách',optional:'Tùy chọn',noLimit:'Không giới hạn',won:'KRW',controlNote:'KORUAL AI sắp xếp ứng viên, nhưng bạn là người duyệt lựa chọn và đặt lịch cuối cùng.',
      waiting:'Đang chờ yêu cầu',detectService:'Nhận diện dịch vụ',structure:'Cấu trúc điều kiện',criteria:'Tiêu chí so sánh',service:'Dịch vụ',priority:'Ưu tiên',next:'Bước tiếp theo',priceTrust:'Giá + uy tín',threeQuotes:'So sánh 3 báo giá',goQuotes:'Đi đến so sánh báo giá',
      quotesTitle:'Không chỉ so giá,\nhãy so cả uy tín.',quotesDesc:'Phân tích yêu cầu để bắt đầu so sánh báo giá phù hợp.',aiRecommend:'AI đề xuất',lowPrice:'Giá thấp',trustLevel:'Điểm uy tín',verified:'Đã xác minh',estimated:'Báo giá dự kiến',reviews:'Đánh giá',response:'Phản hồi',cancel:'Hủy',selectQuote:'Chọn báo giá này',selectRecommended:'Chọn báo giá đề xuất',selectPrompt:'Hãy chọn một báo giá',
      bookingTitle:'Theo dõi đặt lịch\nvà tiến độ.',bookingDesc:'Từ yêu cầu đến hoàn tất, đánh giá và đề xuất tiếp theo.',noBooking:'Chưa có lịch đặt.',noBookingDesc:'Chọn báo giá và lưu yêu cầu đặt lịch để xem tại đây.',findService:'Tìm dịch vụ',received:'Đã tiếp nhận',bookingRequest:'Yêu cầu đặt lịch',requestSaved:'Yêu cầu đã được lưu.',providerCheck:'Đối tác xác nhận',providerStage:'Đang chờ đối tác xác nhận',serviceComplete:'Dịch vụ hoàn tất',reviewAfter:'Có thể đánh giá sau khi hoàn tất.',viewQuotes:'Xem lại báo giá',completeDemo:'Mô phỏng hoàn tất',repeatTitle:'Chuẩn bị cho nhu cầu tiếp theo',repeatDesc:'Khi dữ liệu giao dịch tăng, hệ thống sẽ đề xuất dịch vụ liên quan đúng thời điểm.',
      servicesTitle:'KORUAL\nBản đồ dịch vụ.',servicesDesc:'Mở rộng nhiều danh mục trên cùng một tài khoản và luồng dữ liệu.',lifeService:'Dịch vụ đời sống',lifeDesc:'Chuyển nhà · Vệ sinh · Lắp đặt · Internet',travelDesc:'Vé máy bay · Khách sạn · Di chuyển sân bay',commerceDesc:'Sản phẩm · Đơn hàng · Nhà cung cấp · Giao hàng',aiDesc:'Phân tích · Đề xuất · Tự động hóa',
      myDesc:'Quản lý yêu cầu, đặt lịch và cài đặt tại một nơi.',requests:'Yêu cầu',bookings:'Đặt lịch',completed:'Hoàn tất',aiScope:'Phạm vi AI được phép',serviceAnalysis:'Phân tích dịch vụ',serviceAnalysisDesc:'Cấu trúc điều kiện yêu cầu',candidateRecommend:'Đề xuất ứng viên',candidateRecommendDesc:'So sánh giá, uy tín và tốc độ',autoPay:'Thanh toán tự động',autoPayDesc:'Hiện chưa cho phép',changeCriteria:'Đổi tiêu chí đề xuất',theme:'Giao diện',themeDesc:'Sáng / Tối',platformStatus:'Trạng thái nền tảng',platformStatusDesc:'Railway · GitHub · Health',reset:'Đặt lại dữ liệu Beta',resetDesc:'Xóa trạng thái yêu cầu và đặt lịch trên thiết bị',
      trustTitle:'Hồ sơ uy tín đối tác',trustReason:'Xem lý do đối tác này được đề xuất.',identityVerify:'Xác minh danh tính/doanh nghiệp',userRating:'Điểm người dùng',reviewCount:'Số đánh giá',avgResponse:'Phản hồi trung bình',completedJobs:'Đơn đã hoàn tất',expectedPrice:'Giá dự kiến',recommendRule:'Nguyên tắc đề xuất',recommendRuleDesc:'Trust Score dùng trạng thái xác minh, điểm đánh giá, review, tốc độ phản hồi và dữ liệu vận hành để so sánh. Đây là dữ liệu đối tác Beta và không tự động phê duyệt thanh toán hoặc đặt lịch.',confirm:'Xác nhận',
      bookingInfo:'Nhập thông tin đặt lịch',selectedService:'Dịch vụ đã chọn',selectedQuote:'Báo giá đã chọn',name:'Họ tên',namePlaceholder:'Tên người đặt',phone:'Điện thoại',region:'Khu vực dịch vụ',regionPlaceholder:'Ví dụ: Incheon, Yeongjong',desiredDate:'Ngày mong muốn',bookingNote:'Thông tin đặt lịch Beta được lưu trong KORUAL Supabase. Chưa phát sinh thanh toán.',saveBooking:'Lưu yêu cầu đặt lịch',
      home:'Trang chủ',aiMatch:'AI Match',quote:'Báo giá',profile:'Cá nhân',
      metaConnect:'Các dịch vụ kết nối trong cùng một không gian.',tapNode:'Chạm vào nút để mở'
    }
  };


  const UI_COPY={"requestHero": ["필요한 서비스,\n조건부터 맞추세요.", "Find your service.\nStart with your needs.", "必要なサービスを、\n条件から探そう。", "找到所需服务，\n先确定条件。", "Tìm dịch vụ bạn cần.\nBắt đầu từ nhu cầu."], "requestDesc": ["지역과 일정, 예산을 정하고 가능한 견적을 비교하세요.", "Set your area, date and budget, then compare available quotes.", "地域・日程・予算を決めて、見積もりを比較しましょう。", "选择地区、日期和预算，比较可用报价。", "Chọn khu vực, ngày và ngân sách để so sánh báo giá."], "requestAsk": ["어떤 도움이 필요하세요?", "What help do you need?", "どんなお手伝いが必要ですか？", "您需要什么帮助？", "Bạn cần hỗ trợ gì?"], "requestArea": ["서비스 지역", "Service area", "サービス地域", "服务地区", "Khu vực dịch vụ"], "requestDate": ["희망일 · 선택", "Preferred date · optional", "希望日・任意", "期望日期 · 可选", "Ngày mong muốn · tùy chọn"], "requestBudget": ["예산 상한 · 선택", "Budget limit · optional", "予算上限・任意", "预算上限 · 可选", "Giới hạn ngân sách · tùy chọn"], "requestPrivacy": ["연락처·상세주소·비밀번호는 입력하지 마세요.\n예약자 정보는 예약 단계에서만 입력합니다.", "Do not enter contact details, a full address or passwords.\nBooking details are collected only at the booking step.", "連絡先・詳細住所・パスワードは入力しないでください。\n予約者情報は予約時にのみ入力します。", "请勿输入联系方式、详细地址或密码。\n仅在预约步骤填写预约人信息。", "Không nhập thông tin liên hệ, địa chỉ đầy đủ hoặc mật khẩu.\nThông tin người đặt chỉ được nhập ở bước đặt lịch."], "requestSubmit": ["조건 정리하고 비교", "Review needs and compare", "条件を整理して比較", "整理条件并比较", "Xem nhu cầu và so sánh"], "requestExample": ["예: 20평 집 청소, 주방과 욕실을 중심으로 부탁해요.", "Describe the service and scope you need.", "必要なサービスと作業範囲を入力してください。", "请描述所需服务和工作范围。", "Mô tả dịch vụ và phạm vi bạn cần."], "areaExample": ["예: 인천 영종도", "Example: Incheon, Yeongjong", "例：仁川・永宗島", "例如：仁川永宗岛", "Ví dụ: Incheon, Yeongjong"], "budgetUnit": ["원 단위", "Amount in KRW", "韓国ウォン単位", "韩元金额", "Số tiền bằng KRW"], "catAll": ["전체", "All", "すべて", "全部", "Tất cả"], "catLife": ["생활", "Home & life", "暮らし", "生活", "Đời sống"], "catTravel": ["여행", "Travel", "旅行", "旅行", "Du lịch"], "catWellness": ["웰니스", "Wellness", "ウェルネス", "健康生活", "Chăm sóc sức khỏe"], "catBusiness": ["비즈니스", "Business", "ビジネス", "商务", "Kinh doanh"], "sortDefault": ["기본순", "Default order", "標準順", "默认排序", "Thứ tự mặc định"], "sortName": ["이름순", "Name order", "名前順", "按名称", "Theo tên"], "resetFilters": ["필터 초기화", "Reset filters", "絞り込みを解除", "重置筛选", "Đặt lại bộ lọc"], "sortLabel": ["정렬", "Sort", "並び替え", "排序", "Sắp xếp"], "serviceSearch": ["서비스 검색", "Search services", "サービス検索", "搜索服务", "Tìm dịch vụ"], "regionLabel": ["희망 지역", "Preferred area", "希望地域", "期望地区", "Khu vực mong muốn"], "resumeLabel": ["조건 수정", "Edit conditions", "条件を編集", "修改条件", "Sửa điều kiện"], "allServices": ["모든 서비스", "All services", "すべてのサービス", "全部服务", "Tất cả dịch vụ"], "bannerTitle": ["이사 준비를\n하나의 흐름으로.", "Plan your move\nin one place.", "引っ越し準備を\nひとつの流れで。", "搬家准备，\n一站式安排。", "Chuẩn bị chuyển nhà\ntrong một quy trình."], "bannerDesc": ["이사, 입주청소, 인터넷 설치까지 필요한 일을 한 번에 정리해보세요.", "Organize moving, move-in cleaning and internet installation together.", "引っ越し・入居前清掃・インターネット設置をまとめて整理。", "统一安排搬家、入住清洁和网络安装。", "Sắp xếp chuyển nhà, dọn dẹp và lắp internet cùng lúc."], "bannerAction": ["이사 플랜 시작", "Plan my move", "引っ越しプランを開始", "开始搬家计划", "Lập kế hoạch chuyển nhà"], "nextMoment": ["당신의 다음 순간을 위해", "For your next moment", "あなたの次の一歩に", "为您的下一刻", "Cho khoảnh khắc tiếp theo"], "lifeTitle": ["생활 서비스", "Home services", "生活サービス", "生活服务", "Dịch vụ đời sống"], "travelTitle": ["여행 서비스", "Travel services", "旅行サービス", "旅行服务", "Dịch vụ du lịch"], "lifeBrief": ["이사 · 청소 · 설치 · 공간", "Moving · cleaning · installation · space", "引っ越し・清掃・設置・空間", "搬家 · 清洁 · 安装 · 空间", "Chuyển nhà · dọn dẹp · lắp đặt · không gian"], "wellnessBrief": ["휴식 · 케어 · 일상 회복", "Rest · care · everyday recovery", "休息・ケア・日常の回復", "休息 · 护理 · 日常恢复", "Nghỉ ngơi · chăm sóc · phục hồi"], "demoLabel": ["데모 · 예약 불가", "Demo · booking unavailable", "デモ・予約不可", "演示 · 无法预约", "Bản demo · không thể đặt"], "sampleLabel": ["예시 데이터 · 예약 불가", "Sample data · booking unavailable", "サンプルデータ・予約不可", "示例数据 · 无法预约", "Dữ liệu mẫu · không thể đặt"], "momentStart": ["서비스 말고, 상황으로 시작.", "Start with your situation.", "シーンから始めよう。", "从您的场景开始。", "Bắt đầu từ tình huống của bạn."], "momentDesc": ["필요한 서비스를 KORUAL이 묶어서 정리합니다.", "KORUAL organizes the services you need together.", "必要なサービスをKORUALがまとめます。", "KORUAL为您整理所需服务。", "KORUAL sắp xếp các dịch vụ bạn cần."], "movingPrep": ["이사 준비", "Moving preparation", "引っ越し準備", "搬家准备", "Chuẩn bị chuyển nhà"], "homeCare": ["집 관리", "Home care", "住まいの管理", "家居维护", "Chăm sóc nhà cửa"], "travelPrep": ["여행 준비", "Travel preparation", "旅行準備", "旅行准备", "Chuẩn bị du lịch"], "recovery": ["일상 회복", "Everyday recovery", "日常の回復", "日常恢复", "Phục hồi hằng ngày"], "movingFlow": ["이사 · 청소 · 인터넷을 한 흐름으로", "Moving · cleaning · internet in one plan", "引っ越し・清掃・ネットを一つのプランに", "搬家 · 清洁 · 网络统一安排", "Chuyển nhà · dọn dẹp · internet trong một kế hoạch"], "homeCareDesc": ["청소 · 에어컨 · 수리·시공", "Cleaning · AC · repairs", "清掃・エアコン・修理", "清洁 · 空调 · 维修", "Dọn dẹp · điều hòa · sửa chữa"], "recoveryDesc": ["휴식 · 운동 · 생활 케어", "Rest · exercise · everyday care", "休息・運動・生活ケア", "休息 · 运动 · 生活护理", "Nghỉ ngơi · vận động · chăm sóc"], "resumePrivacy": ["원문은 장기 저장하지 않습니다. 새로고침 후에는 상세 조건을 확인해주세요.", "Original request text is not kept long term. Check the details after reloading.", "原文は長期保存しません。再読み込み後に詳細を確認してください。", "原始请求文本不会长期保存，刷新后请确认详细条件。", "Nội dung gốc không được lưu lâu dài. Kiểm tra chi tiết sau khi tải lại."], "resumeTitle": ["이어서 비교", "Continue comparing", "比較を続ける", "继续比较", "Tiếp tục so sánh"], "checkStatus": ["상태 확인", "Check status", "状態確認", "检查状态", "Kiểm tra trạng thái"], "sampleBooking": ["예시 · 예약 불가", "Sample · booking unavailable", "サンプル・予約不可", "示例 · 无法预约", "Ví dụ · không thể đặt"], "journeyRequest": ["요청 정리", "Review request", "依頼を整理", "整理请求", "Xem yêu cầu"], "journeyCompare": ["견적 비교", "Compare quotes", "見積もり比較", "比较报价", "So sánh báo giá"], "journeyApproval": ["직접 승인", "Your approval", "ご自身で承認", "自行确认", "Bạn phê duyệt"], "journeyManage": ["예약 관리", "Manage bookings", "予約管理", "管理预约", "Quản lý đặt lịch"], "dateMissing": ["일정 미지정", "Date not set", "日程未指定", "未设置日期", "Chưa chọn ngày"], "budgetMissing": ["예산 미지정", "Budget not set", "予算未指定", "未设置预算", "Chưa chọn ngân sách"], "areaMissing": ["지역 미입력", "Area not set", "地域未入力", "未填写地区", "Chưa chọn khu vực"], "resumeSentence": ["{service} 조건을 이어서 사용하세요.", "Continue with your {service} conditions.", "{service}の条件を引き続き利用できます。", "继续使用{service}条件。", "Tiếp tục dùng điều kiện cho {service}."], "serviceCount": ["{count}개 서비스 분야 · {region}", "{count} service categories · {region}", "{count}分野のサービス・{region}", "{count}个服务类别 · {region}", "{count} nhóm dịch vụ · {region}"], "nationwide": ["전국", "All regions", "全国", "全国", "Toàn quốc"], "noServiceResult": ["일치하는 서비스가 없습니다. 필터를 초기화하거나 검색어를 바꾸세요.", "No services match. Reset filters or change your search.", "該当するサービスがありません。絞り込みを解除するか検索語を変更してください。", "没有匹配服务，请重置筛选或修改搜索词。", "Không có dịch vụ phù hợp. Đặt lại bộ lọc hoặc đổi từ khóa."], "internetInstall": ["인터넷·설치", "Internet & installation", "ネット・設置", "网络与安装", "Internet và lắp đặt"], "interiorTitle": ["인테리어", "Interior & repairs", "内装・修理", "室内装修", "Nội thất và sửa chữa"], "moveScope": ["가정 · 원룸 · 사무실 이사", "House · studio · office moves", "住宅・ワンルーム・事務所の引っ越し", "家庭 · 单间 · 办公室搬迁", "Chuyển nhà · căn hộ nhỏ · văn phòng"], "cleanScope": ["입주 · 정기 · 에어컨 세척", "Move-in · regular · AC cleaning", "入居前・定期・エアコン清掃", "入住 · 定期 · 空调清洁", "Dọn trước khi vào ở · định kỳ · điều hòa"], "installScope": ["인터넷 · 가전 설치", "Internet · appliance installation", "ネット・家電設置", "网络 · 家电安装", "Internet · lắp thiết bị"], "interiorScope": ["공간 · 가구 · 수리·시공", "Spaces · furniture · repairs", "空間・家具・修理工事", "空间 · 家具 · 维修施工", "Không gian · nội thất · sửa chữa"], "regionNote": ["전국 17개 시·도에서 희망 지역을 선택할 수 있습니다. 실제 제공 여부는 서비스와 파트너별 확인이 필요합니다.", "Choose from 17 regions in Korea. Availability must be checked for each service and provider.", "韓国の17地域から選べます。提供可否はサービスと業者ごとに確認が必要です。", "可选择韩国17个地区，实际服务情况需按服务和合作方确认。", "Chọn trong 17 khu vực tại Hàn Quốc. Cần kiểm tra khả năng cung cấp theo dịch vụ và đối tác."], "scopeTitle": ["작업 범위 · 선택", "Scope · optional", "作業範囲・任意", "工作范围 · 可选", "Phạm vi · tùy chọn"], "scopeNote": ["포함할 항목을 선택하세요. 실제 제공 범위와 추가 비용은 업체 확인이 필요합니다.", "Choose what to include. Confirm actual scope and extra charges with the provider.", "含める作業を選択。実際の範囲と追加料金は業者に確認してください。", "请选择包含项目，实际范围与额外费用需向服务方确认。", "Chọn hạng mục cần có. Xác nhận phạm vi và phụ phí với nhà cung cấp."], "scopeKitchen": ["주방 청소", "Kitchen cleaning", "キッチン清掃", "厨房清洁", "Dọn bếp"], "scopeBath": ["욕실 청소", "Bathroom cleaning", "浴室清掃", "浴室清洁", "Dọn phòng tắm"], "scopeWindow": ["창틀 청소", "Window frame cleaning", "窓枠清掃", "窗框清洁", "Vệ sinh khung cửa"], "scopeAC": ["에어컨 세척", "AC cleaning", "エアコン洗浄", "空调清洁", "Vệ sinh điều hòa"], "scopePack": ["짐 포장", "Packing", "荷造り", "打包", "Đóng gói đồ"], "scopeFurniture": ["큰 가구 운반", "Large furniture moving", "大型家具の運搬", "大件家具搬运", "Chuyển đồ nội thất lớn"], "scopeAppliance": ["가전 운반", "Appliance moving", "家電の運搬", "家电搬运", "Chuyển thiết bị gia dụng"], "scopeCleanMove": ["입주청소 함께 비교", "Compare move-in cleaning too", "入居前清掃も比較", "同时比较入住清洁", "So sánh dọn nhà trước khi vào ở"], "scopeInternet": ["인터넷 신규 설치", "New internet installation", "ネット新規設置", "安装新网络", "Lắp internet mới"], "scopeInstall": ["가전 설치", "Appliance installation", "家電設置", "家电安装", "Lắp thiết bị gia dụng"], "scopeRemoval": ["기존 기기 철거", "Remove existing equipment", "既存機器の撤去", "拆除现有设备", "Tháo thiết bị cũ"], "imageNote": ["이미지는 서비스 이해를 돕기 위한 예시입니다.", "Images illustrate service categories.", "画像はサービスのイメージです。", "图片仅用于展示服务类别。", "Hình ảnh minh họa các nhóm dịch vụ."], "conditionReady": ["예약 조건 충족", "Booking conditions met", "予約条件を満たしています", "满足预约条件", "Đáp ứng điều kiện đặt lịch"], "conditionDemo": ["데모 업체 · 실제 예약 불가", "Demo provider · no real booking", "デモ業者・実際の予約不可", "演示服务方 · 无法实际预约", "Nhà cung cấp demo · không thể đặt thật"], "conditionCheck": ["예약 전 일정·조건 확인 필요", "Check schedule and terms before booking", "予約前に日程・条件を確認", "预约前请确认日程与条件", "Kiểm tra lịch và điều kiện trước khi đặt"]};
  Object.assign(UI_COPY,{"charterTitle": ["전세기 예약", "Private charter", "プライベートチャーター", "包机预订", "Thuê chuyến bay riêng"], "charterCategory": ["맞춤 항공 이동 · 예약 준비 중", "Custom air travel · coming soon", "専用航空移動・予約準備中", "定制航空出行 · 即将开放", "Bay theo yêu cầu · sắp ra mắt"], "charterStatus": ["예약 준비 중", "Booking coming soon", "予約準備中", "预订即将开放", "Sắp mở đặt chuyến"], "charterNotice": ["운항사 제휴가 연결되면 맞춤 견적과 예약을 제공할 예정입니다. 현재 예약·결제·문의 접수는 제공하지 않습니다.", "Quotes and bookings are planned after operator partnerships are connected. Booking, payment and inquiry submission are currently unavailable.", "運航会社との提携後に見積・予約を提供予定です。現在、予約・決済・問い合わせ受付は行っていません。", "运营商合作接入后计划提供报价和预订，目前不支持预订、付款或提交咨询。", "Dự kiến cung cấp báo giá và đặt chuyến sau khi kết nối đối tác khai thác. Hiện chưa hỗ trợ đặt, thanh toán hoặc gửi yêu cầu."], "charterChecklist": ["견적 문의 준비사항", "Prepare for a quote inquiry", "見積相談の準備事項", "报价咨询准备事项", "Chuẩn bị hỏi báo giá"], "charterAirports": ["출발 공항과 도착 공항", "Departure and arrival airports", "出発・到着空港", "出发和到达机场", "Sân bay đi và đến"], "charterDate": ["출발 날짜·시간과 편도·왕복 여부", "Departure date and time, one-way or round trip", "出発日時・片道または往復", "出发日期时间及单程或往返", "Ngày giờ đi, một chiều hoặc khứ hồi"], "charterPassengers": ["탑승 인원과 수하물 규모", "Passenger count and luggage needs", "搭乗人数・荷物の量", "乘客人数和行李需求", "Số hành khách và nhu cầu hành lý"], "charterBudget": ["예산과 일정 변경 가능 범위", "Budget and schedule flexibility", "予算・日程変更の可否", "预算及时间灵活性", "Ngân sách và độ linh hoạt lịch trình"], "charterPrivacy": ["여권·연락처·결제정보는 지금 입력하지 마세요.", "Do not enter passport, contact or payment details here.", "ここに旅券・連絡先・決済情報を入力しないでください。", "请勿在此输入护照、联系方式或付款信息。", "Không nhập hộ chiếu, liên hệ hoặc thông tin thanh toán tại đây."], "closeCharter": ["닫기", "Close", "閉じる", "关闭", "Đóng"], "clearBudget": ["예산 상한 해제", "Remove budget limit", "予算上限を解除", "取消预算上限", "Bỏ giới hạn ngân sách"], "editRequest": ["조건 수정", "Edit conditions", "条件を変更", "修改条件", "Sửa điều kiện"], "startRequest": ["요청 작성", "Start request", "依頼を作成", "填写需求", "Tạo yêu cầu"], "budgetEmpty": ["예산 상한을 해제해 다시 비교할 수 있습니다. 검증 업체 설정은 유지됩니다.", "Remove the budget limit to compare again. Your verified-provider setting stays enabled.", "予算上限を解除して再比較できます。認証業者の設定は維持されます。", "可取消预算上限重新比较，已验证服务方设置保持不变。", "Bỏ giới hạn ngân sách để so sánh lại. Giữ nguyên cài đặt nhà cung cấp đã xác minh."], "verifiedEmpty": ["검증 조건을 충족하는 견적이 없습니다. 조건을 수정하거나 나중에 다시 조회해주세요.", "No quotes meet your verification conditions. Edit your request or retry later.", "認証条件に合う見積がありません。条件変更または後で再確認してください。", "没有符合验证条件的报价，请修改需求或稍后重试。", "Chưa có báo giá đáp ứng điều kiện xác minh. Sửa yêu cầu hoặc thử lại sau."]});
  Object.assign(UI_COPY,{"businessCard": ["비즈니스 서비스", "Business services", "ビジネスサービス", "商务服务", "Dịch vụ doanh nghiệp"], "businessCardDesc": ["커머스 운영 · AI 조건 분석", "Commerce operations · AI request analysis", "コマース運営・AI条件分析", "电商运营 · AI需求分析", "Vận hành thương mại · phân tích yêu cầu AI"]});
  Object.assign(UI_COPY,{"acCategory": ["에어컨 청소", "AC cleaning", "エアコン清掃", "空调清洁", "Vệ sinh điều hòa"], "acDesc": ["벽걸이 · 스탠드 · 시스템 에어컨", "Wall-mounted · floor-standing · system AC", "壁掛け・床置き・業務用", "壁挂 · 立式 · 中央空调", "Treo tường · tủ đứng · hệ thống"], "repairCategory": ["집수리", "Home repairs", "住まいの修理", "家居维修", "Sửa chữa nhà"], "repairDesc": ["수리 범위 · 현장 조건 확인", "Check repair scope and site conditions", "修理範囲・現場条件の確認", "确认维修范围和现场条件", "Xác nhận phạm vi và hiện trạng"], "hotelCategory": ["숙소 예약", "Accommodation", "宿泊予約", "住宿预订", "Đặt chỗ lưu trú"], "hotelDesc": ["호텔 · 리조트 · 예약 준비 중", "Hotels · resorts · coming soon", "ホテル・リゾート・準備中", "酒店 · 度假村 · 即将开放", "Khách sạn · khu nghỉ dưỡng · sắp ra mắt"], "airportCategory": ["공항 이동", "Airport transfer", "空港送迎", "机场接送", "Đưa đón sân bay"], "airportDesc": ["출발 공항 · 인원 · 예약 준비 중", "Airport · passengers · coming soon", "空港・人数・準備中", "机场 · 人数 · 即将开放", "Sân bay · số khách · sắp ra mắt"], "preparing": ["서비스 준비 중", "Service coming soon", "サービス準備中", "服务即将开放", "Dịch vụ sắp ra mắt"], "preparingNotice": ["현재 제휴 업체 예약·결제·문의 접수는 제공하지 않습니다. 개인정보를 입력하지 마세요.", "Partner booking, payment and inquiry submission are currently unavailable. Do not enter personal information.", "現在、提携業者の予約・決済・問い合わせ受付はありません。個人情報を入力しないでください。", "目前不提供合作方预订、付款或咨询提交，请勿输入个人信息。", "Hiện chưa hỗ trợ đặt, thanh toán hoặc gửi yêu cầu đến đối tác. Không nhập thông tin cá nhân."]});
  Object.assign(UI_COPY,{
    browseFields:['분야별','Categories','分野別','按类别','Danh mục'],
    browseGoals:['목적별','By goal','目的別','按目的','Mục đích'],
    browseSaved:['저장함','Saved','保存済み','已收藏','Đã lưu'],
    moveIn:['이사·입주','Move in','引越し・入居','搬家入住','Chuyển nhà'],
    holiday:['여행 준비','Plan a trip','旅行準備','出行准备','Du lịch'],
    hosting:['숙소 운영','Run a stay','宿泊施設運営','住宿经营','Kinh doanh lưu trú'],
    gifts:['선물·답례','Gifts','ギフト','礼赠','Quà tặng'],
    pinService:['저장','Save','保存','收藏','Lưu'],
    unpinService:['저장 해제','Remove','保存解除','取消收藏','Bỏ lưu'],
    browseEmpty:['카드의 책갈피를 누르면 이 기기에 저장됩니다.','Use a bookmark to save a service on this device.','ブックマークでこの端末に保存できます。','点击书签可在本机收藏。','Nhấn dấu trang để lưu trên thiết bị này.'],
    browseBack:['전체 둘러보기','Browse all','一覧へ','浏览全部','Xem tất cả'],
    memoryOnly:['이 창에서만 저장됩니다.','Saved for this page only.','このページのみ保存されます。','仅在本页保留。','Chỉ lưu trong trang này.'],
    directorySearch:['타월, 이사, 항공권','Towels, moving, flights','タオル、引越し、航空券','毛巾、搬家、机票','Khăn, chuyển nhà, vé máy bay'],
    directoryOther:['전체에서 {n}개 보기','Show all {n} results','すべての結果を表示（{n}件）','查看全部 {n} 项','Xem tất cả {n} kết quả'],
    directoryShow:['준비 중인 항목 보기','Show upcoming services','準備中も表示','显示筹备中的服务','Hiển thị dịch vụ sắp ra mắt'],
    directoryClear:['검색어 지우기','Clear search','検索語を消去','清除搜索','Xóa từ khóa'],
    directoryNone:['현재 조건에 맞는 항목이 없습니다.','No matches with these filters.','条件に合う項目がありません。','没有符合条件的结果。','Không có kết quả phù hợp.'],
    directoryTotal:['{count}개 항목','Results · {count}','{count}件','共 {count} 项','{count} kết quả'],
    directoryArea:['희망 지역은 요청서에 반영됩니다. 제공 가능 여부는 별도 확인이 필요합니다.','Your preferred area is added to the request. Availability needs confirmation.','希望地域は依頼に反映されます。対応可否は要確認です。','您的意向地区将填入需求单，实际服务范围需确认。','Khu vực được thêm vào yêu cầu. Cần xác nhận khả năng phục vụ.'],
    directorySort:['이용 가능순','Available first','利用可能順','可用优先','Có sẵn trước'],
    servicesTitle:['서비스 찾기','Find a service','サービスを探す','查找服务','Tìm dịch vụ'],
    serviceTab:['서비스','Services','サービス','服务','Dịch vụ'],
    operatorEntry:['운영자 로그인 ↗','Operator login ↗','管理者ログイン ↗','管理员登录 ↗','Đăng nhập quản trị ↗'],
    catShop:['쇼핑','Shop','ショップ','购物','Mua sắm'],
    catJet:['전세기','Charter','チャーター','包机','Thuê chuyến'],
    hidePending:['준비 중 제외','Hide upcoming','準備中を除く','隐藏筹备中','Ẩn mục sắp ra mắt'],
    pendingBadge:['준비 중','Soon','準備中','筹备中','Sắp có'],
    buyTowel:['타월 구매','Shop towels','タオル購入','购买毛巾','Mua khăn'],
    towelGift:['골드 자수 · 선물 케이스','Gold embroidery · Gift case','金糸刺繍・ギフト箱','金色刺绣 · 礼盒','Thêu vàng · Hộp quà'],
    bulkTowel:['숙소 납품 견적','Hotel supply quote','宿泊施設向け見積もり','酒店供货报价','Báo giá khách sạn'],
    towelWholesale:['무자수 타월 · 수량별 단가','Plain towels · Volume pricing','無地タオル・数量別単価','无刺绣毛巾 · 阶梯价','Khăn trơn · Giá theo số lượng']
  });
  for(const [key,values] of Object.entries(UI_COPY)){
    supported.forEach((language,index)=>T[language][key]=values[index]);
  }

  const B=[["[data-service=\"이사\"].service-row strong", "moving"],["[data-service=\"입주청소\"].service-row strong", "cleaning"],["[data-service=\"인터넷 설치\"].service-row strong", "internetInstall"],["[data-service=\"인테리어\"].service-row strong", "interiorTitle"],["[data-service=\"웰니스\"].service-row strong", "catWellness"],["[data-service=\"이사\"].service-row em", "moveScope"],["[data-service=\"입주청소\"].service-row em", "cleanScope"],["[data-service=\"인터넷 설치\"].service-row em", "installScope"],["[data-service=\"인테리어\"].service-row em", "interiorScope"],["[data-service=\"웰니스\"].service-row em", "recoveryDesc"],[".coverage-note", "regionNote"],["#languageToggle", "languageTitle", "aria-label"],[".brand-home", "home", "aria-label"],["#themeToggle", "theme", "aria-label"],["#statusButton", "platformStatus", "aria-label"],["[data-ui-screen=\"home\"]", "home"],["[data-ui-screen=\"match\"]", "aiMatch"],["[data-ui-screen=\"services\"]", "service"],["[data-ui-screen=\"quotes\"]", "quote"],["[data-ui-screen=\"bookings\"]", "booking"],["[data-home-example*=\"20평\"]", "cleaning"],["[data-home-example*=\"에어컨\"]", "promptAir"],["[data-home-example*=\"이사와\"]", "moving"],["[data-home-example*=\"여행 항공\"]", "travel"],[".new-home-hero h1", "requestHero", "html"], [".new-hero-description", "requestDesc"], [".request-main>span", "requestAsk"], [".request-fields label:nth-child(1)>span", "requestArea"], [".request-fields label:nth-child(2)>span", "requestDate"], [".request-fields label:nth-child(3)>span", "requestBudget"], [".request-footer p", "requestPrivacy", "html"], ["#homeRequestForm button[type=\"submit\"]", "requestSubmit"], ["#homeRequestInput", "requestExample", "placeholder"], ["#homeRequestRegion", "areaExample", "placeholder"], ["#homeRequestBudget", "budgetUnit", "placeholder"], ["[data-service-category=\"all\"]", "catAll"], ["[data-service-category=\"life\"]", "catLife"], ["[data-service-category=\"travel\"]", "catTravel"], ["[data-service-category=\"wellness\"]", "catWellness"], ["[data-service-category=\"business\"]", "catBusiness"], ["#serviceSort option[value=\"default\"]", "directorySort"], ["#serviceSort option[value=\"name\"]", "sortName"], ["#resetServiceFilters", "resetFilters"], ["#serviceSortLabel", "sortLabel"], ["#serviceSearchLabel", "serviceSearch"], ["#serviceRegionLabel", "regionLabel"], [".new-feature h2", "bannerTitle", "html"], [".new-feature p", "bannerDesc"], [".new-feature button", "bannerAction", "prefixArrow"], [".new-section-head h2", "nextMoment"], [".new-section-head>button", "allServices", "prefixArrow"], ["[data-open-category=\"life\"] strong", "lifeTitle"], ["[data-open-category=\"travel\"] strong", "travelTitle"], ["[data-open-category=\"wellness\"] strong", "catWellness"], ["[data-open-category=\"life\"] em", "lifeBrief"], ["[data-open-category=\"travel\"] em", "travelDesc"], ["[data-open-category=\"wellness\"] em", "wellnessBrief"],
    ['.home-hero h1','homeHero','html'],
    ['.home-hero>p','homeDesc'],['.hero-cta .cta-copy strong','ask'],
    ['.section-title h2','quick',null,0],['.section-title>button','all',null,0],
    ['.quick-card[data-service="이사"] strong','moving'],['.quick-card[data-service="이사"] em','compareQuote'],
    ['.quick-card[data-service="입주청소"] strong','cleaning'],['.quick-card[data-service="입주청소"] em','fastMatch'],
    ['.quick-card[data-service="인터넷 설치"] strong','internet'],['.quick-card[data-service="인터넷 설치"] em','installCompare'],
    ['.quick-card[data-service="여행"] strong','travel'],['.quick-card[data-service="여행"] em','journey'],
    ['.section-title h2','smartFlow',null,1],
    ['.flow-labels span','request',null,0],['.flow-labels span','match',null,1],['.flow-labels span','compare',null,2],['.flow-labels span','booking',null,3],['.flow-card p','flowDesc'],
    ['.section-title h2','forYou',null,2],
    ['.screen[data-screen="match"] .screen-heading h2','matchTitle','html'],['.screen[data-screen="match"] .screen-heading p','matchDesc'],['#matchInput','matchPlaceholder','placeholder'],['#composerHint','natural'],['#matchForm button[type="submit"]','analyze','prefixArrow'],
    ['.prompt-row button','promptMove',null,0],['.prompt-row button','promptAir',null,1],['.prompt-row button','promptTravel',null,2],
    ['.agent-control-head strong','controlTitle'],['[data-priority="balanced"]','balanced'],['[data-priority="price"]','price'],['[data-priority="trust"]','trust'],['[data-priority="speed"]','speed'],
    ['.switch-line strong','verifiedOnly'],['.switch-line small','excludeUnverified'],['.budget-line strong','budgetCap'],['.budget-line small','optional'],['#budgetCap','noLimit','placeholder'],['.budget-line em','won'],['.control-note','controlNote','bullet'],
    ['#analysisTitle','waiting'],['#detectedBundle span','detectService',null,0],['#detectedBundle span','structure',null,1],['#detectedBundle span','criteria',null,2],
    ['.analysis-grid>div small','service',null,0],['.analysis-grid>div small','priority',null,1],['.analysis-grid>div small','next',null,2],['#goQuotes','goQuotes','prefixArrow'],
    ['.screen[data-screen="quotes"] .screen-heading h2','quotesTitle','html'],['.screen[data-screen="quotes"] .screen-heading p','quotesDesc'],['[data-sort="recommended"]','aiRecommend'],['[data-sort="price"]','lowPrice'],['[data-sort="trust"]','trustLevel'],
    ['.trust-trigger','verified',null,0],['.trust-trigger','verified',null,1],['.trust-trigger','verified',null,2],
    ['.quote-card .price-row small','estimated',null,0],['.quote-card .price-row small','estimated',null,1],['.quote-card .price-row small','estimated',null,2],
    ['.quote-card .fact-grid span:nth-child(1) small','reviews',null,0],['.quote-card .fact-grid span:nth-child(1) small','reviews',null,1],['.quote-card .fact-grid span:nth-child(1) small','reviews',null,2],
    ['.quote-card .fact-grid span:nth-child(2) small','response',null,0],['.quote-card .fact-grid span:nth-child(2) small','response',null,1],['.quote-card .fact-grid span:nth-child(2) small','response',null,2],
    ['.select-quote','selectQuote','prefixArrow',0],['.select-quote','selectQuote','prefixArrow',1],['.select-quote','selectQuote','prefixArrow',2],['#stickyQuoteName','selectPrompt'],
    ['.screen[data-screen="bookings"] .screen-heading h2','bookingTitle','html'],['.screen[data-screen="bookings"] .screen-heading p','bookingDesc'],['#emptyBooking>strong','noBooking'],['#emptyBooking>p','noBookingDesc'],['#emptyBooking>button','findService'],
    ['.booking-card-head>span','received'],['.timeline-item strong','bookingRequest',null,0],['.timeline-item small','requestSaved',null,0],['.timeline-item strong','providerCheck',null,1],['.timeline-item small','providerStage',null,1],['.timeline-item strong','serviceComplete',null,2],['.timeline-item small','reviewAfter',null,2],['.booking-actions button','viewQuotes',null,0],['#completeDemo','completeDemo'],['#repeatCard strong','repeatTitle'],['#repeatMessage','repeatDesc'],
    ['.screen[data-screen="services"] .screen-heading h2','servicesTitle','html'],['.screen[data-screen="services"] .screen-heading p','servicesDesc'],
    ['.service-row[data-service="생활 서비스"] strong','lifeService'],['.service-row[data-service="생활 서비스"] em','lifeDesc'],['.service-row[data-service="여행"] em','travelDesc'],['.service-row[data-service="커머스 운영"] em','commerceDesc'],['.service-row[data-service="AI 추천"] em','aiDesc'],
    ['.profile-hero p','myDesc'],['.profile-stats small','requests',null,0],['.profile-stats small','bookings',null,1],['.profile-stats small','completed',null,2],
    ['.agent-profile-head strong','aiScope'],['.permission-list strong','serviceAnalysis',null,0],['.permission-list small','serviceAnalysisDesc',null,0],['.permission-list strong','candidateRecommend',null,1],['.permission-list small','candidateRecommendDesc',null,1],['.permission-list strong','autoPay',null,2],['.permission-list small','autoPayDesc',null,2],['#openAgentControl','changeCriteria','prefixArrow'],
    ['#profileTheme strong','theme'],['#profileTheme small','themeDesc'],['#showPlatformStatus strong','platformStatus'],['#showPlatformStatus small','platformStatusDesc'],['#resetDemo strong','reset'],['#resetDemo small','resetDesc'],
    ['#languageTitle','languageTitle'],['.language-note','languageNote'],
    ['#trustTitle','trustTitle'],['#trustReason','trustReason'],['.trust-evidence article small','identityVerify',null,0],['.trust-evidence article small','userRating',null,1],['.trust-evidence article small','reviewCount',null,2],['.trust-evidence article small','avgResponse',null,3],['.trust-evidence article small','completedJobs',null,4],['.trust-evidence article small','expectedPrice',null,5],['.trust-disclosure strong','recommendRule'],['.trust-disclosure p','recommendRuleDesc'],['#trustCloseAction','confirm','prefixCheck'],
    ['#bookingTitle','bookingInfo'],['.sheet-summary span','selectedService',null,0],['.sheet-summary span','selectedQuote',null,1],['.field-grid label>span','name',null,0],['#customerName','namePlaceholder','placeholder'],['.field-grid label>span','phone',null,1],['.field-grid label>span','region',null,2],['#customerRegion','regionPlaceholder','placeholder'],['.field-grid label>span','desiredDate',null,3],['.sheet-note','bookingNote'],['#submitBooking','saveBooking'],
    ['.tab[data-tab="home"] small','home'],['.tab[data-tab="match"] small','aiMatch'],['.tab[data-tab="quotes"] small','quote'],['.tab[data-tab="bookings"] small','booking'],['.tab[data-tab="profile"] small','profile'],
    ['.meta-hud>strong','metaConnect'],['.meta-hud>small','tapNode']
  ];

  const DYNAMIC={
    ko:{
      '조건 분석 완료':'조건 분석 완료','검증 파트너 · 베타':'검증 파트너 · 베타','추천':'추천','가성비':'가성비','프리미엄':'프리미엄','매우 빠름':'매우 빠름','빠름':'빠름','유연':'유연','보증 강화':'보증 강화',
      '서버에서 검증된 베타 견적을 불러오는 중…':'서버에서 검증된 베타 견적을 불러오는 중…','저장 중…':'저장 중…','완료됨':'완료됨','처리 중…':'처리 중…'
    },
    en:{
      '조건 분석 완료':'Analysis complete','검증 파트너 · 베타':'Verified partner · Beta','추천':'Recommended','가성비':'Best value','프리미엄':'Premium','매우 빠름':'Very fast','빠름':'Fast','유연':'Flexible','보증 강화':'Extended guarantee',
      '서버에서 검증된 베타 견적을 불러오는 중…':'Loading server-verified beta quotes…','저장 중…':'Saving…','완료됨':'Completed','처리 중…':'Processing…'
    },
    ja:{
      '조건 분석 완료':'条件分析完了','검증 파트너 · 베타':'認証パートナー · Beta','추천':'おすすめ','가성비':'コスパ','프리미엄':'プレミアム','매우 빠름':'非常に速い','빠름':'速い','유연':'柔軟','보증 강화':'保証強化',
      '서버에서 검증된 베타 견적을 불러오는 중…':'サーバー検証済みのベータ見積を読み込み中…','저장 중…':'保存中…','완료됨':'完了','처리 중…':'処理中…'
    },
    zh:{
      '조건 분석 완료':'条件分析完成','검증 파트너 · 베타':'认证伙伴 · Beta','추천':'推荐','가성비':'高性价比','프리미엄':'高级','매우 빠름':'非常快','빠름':'快速','유연':'灵活','보증 강화':'加强保障',
      '서버에서 검증된 베타 견적을 불러오는 중…':'正在加载服务器验证的Beta报价…','저장 중…':'保存中…','완료됨':'已完成','처리 중…':'处理中…'
    },
    vi:{
      '조건 분석 완료':'Phân tích hoàn tất','검증 파트너 · 베타':'Đối tác đã xác minh · Beta','추천':'Đề xuất','가성비':'Giá tốt','프리미엄':'Cao cấp','매우 빠름':'Rất nhanh','빠름':'Nhanh','유연':'Linh hoạt','보증 강화':'Bảo đảm mở rộng',
      '서버에서 검증된 베타 견적을 불러오는 중…':'Đang tải báo giá Beta đã được máy chủ xác minh…','저장 중…':'Đang lưu…','완료됨':'Hoàn tất','처리 중…':'Đang xử lý…'
    }
  };

  for(const [key,values] of Object.entries(UI_COPY)){
    supported.forEach((language,index)=>{
      DYNAMIC[language] ||= {};
      if(!values[0].includes('\n'))DYNAMIC[language][values[0]]=values[index];
    });
  }
  const exact={
    '아직 요청이 없어요':'noRequest','필요한 서비스를 입력해보세요.':'tryService','최근 요청을 기반으로 다음 행동을 여기에 추천합니다.':'recentHelp',
    '견적을 선택하세요':'selectPrompt','요청을 기다리는 중':'waiting','가격 + 신뢰':'priceTrust','3개 견적 비교':'threeQuotes',
    '서비스 찾기':'findService','접수됨':'received','완료 시뮬레이션':'completeDemo','확인':'confirm',
    '예약 요청 저장':'saveBooking','취소':'cancel','검증':'verified','홈':'home','서비스':'service','AI 매칭':'aiMatch','AI매칭':'aiMatch','견적':'quote','예약':'booking','내정보':'profile'
  };

  let lang='ko';
  try{
    const saved=localStorage.getItem(STORAGE_KEY);
    if(supported.includes(saved)) lang=saved;
    else {
      const browser=(navigator.language||'ko').toLowerCase();
      if(browser.startsWith('en'))lang='en'; else if(browser.startsWith('ja'))lang='ja'; else if(browser.startsWith('zh'))lang='zh'; else if(browser.startsWith('vi'))lang='vi';
    }
  }catch(_){}

  function setText(el,value,mode){
    if(!el||value==null)return;
    if(mode==='html'){
      const parts=String(value).split('\n');
      el.innerHTML=parts.map((x,i)=>i===parts.length-1&&el.querySelector?.('em')?x:'').join('');
      if(el.matches('.home-hero h1,.new-home-hero h1')){
        const [a,b]=parts;el.innerHTML=escape(a)+'<br><em>'+escape(b||'')+'</em>';
      }else el.innerHTML=parts.map(escape).join('<br>');
    }else if(mode==='aria-label')el.setAttribute('aria-label',value);
    else if(mode==='placeholder')el.setAttribute('placeholder',value);
    else if(mode==='prefixArrow')el.innerHTML=escape(value)+' <b>→</b>';
    else if(mode==='prefixCheck')el.innerHTML=escape(value)+' <span>✓</span>';
    else if(mode==='bullet')el.innerHTML='<span>●</span> '+escape(value);
    else if(el.textContent!==value) el.textContent=value;
  }
  function escape(v){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c]))}

  B.push(['[data-ui-screen="profile"]','profile'],['[data-tab="services"] small','serviceTab'],['.account-links a:nth-child(1)','buyTowel'],['.account-links a:nth-child(2)','bulkTowel'],['.account-links a:nth-child(3)','operatorEntry'],['[data-service-category="shop"]','catShop'],['[data-service-category="charter"]','catJet'],
    ['#hidePreparingLabel','hidePending'],['#shopPersonal','buyTowel'],['#shopSupply','bulkTowel'],
    ['#shopPersonalNote','towelGift'],['#shopSupplyNote','towelWholesale'],
    ['.korual-paths a:first-child strong','buyTowel'],['.korual-paths a:last-child strong','bulkTowel']);
  function applyBindings(){
    const dict=T[lang]||T.ko;
    for(const [selector,key,mode,index] of B){
      const nodes=[...document.querySelectorAll(selector)];
      const el=index==null?nodes[0]:nodes[index];
      if(el)setText(el,dict[key],mode);
    }
    document.documentElement.lang=lang==='zh'?'zh-CN':lang;
    const code=document.getElementById('languageCode');if(code)code.textContent=codeLabel[lang];
    document.querySelectorAll('[data-language]').forEach(btn=>btn.classList.toggle('is-active',btn.dataset.language===lang));
    applyExact(document.body);
    translateHeader();
  }

  function translateHeader(){
    const active=document.querySelector('.screen.is-active')?.dataset.screen||location.hash.slice(1)||'home';
    const map={
      home:['KORUAL','AI Service OS'],
      match:['AI Match',{ko:'조건을 자연어로 입력',en:'Describe your needs naturally',ja:'自然な言葉で条件入力',zh:'用自然语言描述需求',vi:'Mô tả nhu cầu tự nhiên'}],
      quotes:['Smart Quotes',{ko:'가격 · 신뢰 · 조건 비교',en:'Price · trust · terms',ja:'価格・信頼・条件を比較',zh:'价格 · 信任 · 条件比较',vi:'Giá · uy tín · điều kiện'}],
      bookings:['Bookings',{ko:'예약과 진행 상태',en:'Bookings and progress',ja:'予約と進行状況',zh:'预约与进度',vi:'Đặt lịch và tiến độ'}],
      services:['Services',{ko:'KORUAL 서비스 맵',en:'KORUAL service map',ja:'KORUALサービスマップ',zh:'KORUAL服务地图',vi:'Bản đồ dịch vụ KORUAL'}],
      profile:['My KORUAL',{ko:'설정과 플랫폼 상태',en:'Settings and platform status',ja:'設定とプラットフォーム状態',zh:'设置与平台状态',vi:'Cài đặt và trạng thái nền tảng'}]
    };
    const val=map[active]||map.home;
    const title=document.getElementById('headerTitle'),sub=document.getElementById('headerSubtitle');
    if(title && title.textContent!==val[0])title.textContent=val[0];
    const subtitle=typeof val[1]==='string'?val[1]:(val[1][lang]||val[1].ko);
    if(sub && sub.textContent!==subtitle)sub.textContent=subtitle;
  }

  function applyExact(root){
    const dict=T[lang]||T.ko;
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT);
    let el=root.nodeType===1?root:null;
    while(el){
      if(el.children.length===0){
        const source=el.dataset?.i18nSource||el.textContent.trim();
        const dynamic=(DYNAMIC[lang]||{})[source];
        if(exact[source]||dynamic){
          if(el.dataset)el.dataset.i18nSource=source;
          const translated=dynamic||dict[exact[source]]||source;
          if(el.textContent!==translated)el.textContent=translated;
        }
      }
      el=walker.nextNode();
    }
  }

  const sheet=document.getElementById('languageSheet');
  const toggle=document.getElementById('languageToggle');
  const close=document.getElementById('closeLanguageSheet');
  function openSheet(){if(sheet){sheet.hidden=false;document.body.style.overflow='hidden'}}
  function closeSheet(){if(sheet){sheet.hidden=true;document.body.style.overflow=''}}
  toggle?.addEventListener('click',openSheet);
  close?.addEventListener('click',closeSheet);
  sheet?.addEventListener('click',e=>{if(e.target===sheet)closeSheet()});
  document.querySelectorAll('[data-language]').forEach(btn=>btn.addEventListener('click',()=>{
    lang=btn.dataset.language;
    try{localStorage.setItem(STORAGE_KEY,lang)}catch(_){}
    applyBindings();closeSheet();window.dispatchEvent(new CustomEvent('korual:language-changed')); 
  }));

  const observer=new MutationObserver(records=>{
    let needsHeader=false;
    for(const record of records){
      if(record.target?.id==='headerTitle'||record.target?.id==='headerSubtitle')needsHeader=true;
      for(const node of record.addedNodes||[]){
        if(node.nodeType===1)applyExact(node);
      }
      if(record.type==='characterData'||record.type==='childList'){
        const parent=record.target.nodeType===3?record.target.parentElement:record.target;
        if(parent&&parent.children.length===0){
          const src=parent.textContent.trim();
          const dynamic=(DYNAMIC[lang]||{})[src];
          if(exact[src]||dynamic){
            parent.dataset.i18nSource=src;
            const translated=dynamic||(T[lang]||T.ko)[exact[src]]||src;
            if(parent.textContent!==translated)parent.textContent=translated;
          }
        }
      }
    }
    if(needsHeader)translateHeader();
  });

  applyBindings();
  observer.observe(document.body,{subtree:true,childList:true,characterData:true});
  window.addEventListener('korual:screen-changed',()=>{applyExact(document.body);translateHeader()});
  window.addEventListener('hashchange',()=>setTimeout(()=>{applyBindings();translateHeader()},0));
  window.KORUAL_I18N={translate:(key)=>(T[lang]||T.ko)[key]||key,getLanguage:()=>lang,setLanguage:(next)=>{if(supported.includes(next)){lang=next;try{localStorage.setItem(STORAGE_KEY,lang)}catch(_){}applyBindings();window.dispatchEvent(new CustomEvent('korual:language-changed'))}}};
  window.dispatchEvent(new CustomEvent('korual:language-changed'));
})();
