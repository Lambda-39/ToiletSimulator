(function (ns) {
    'use strict';

    /**
     * 利用者の性別
     * @readonly
     * @enum {string}
     */
    const Gender = Object.freeze({
        MALE: 'MALE',
        FEMALE: 'FEMALE'
    });

    /**
     * トイレ設備の種別
     * @readonly
     * @enum {string}
     */
    const ToiletType = Object.freeze({
        MALE_STALL: 'MALE_STALL',     // 男子個室
        MALE_URINAL: 'MALE_URINAL',   // 男子小便器
        FEMALE_STALL: 'FEMALE_STALL', // 女子個室
        SHARED_STALL: 'SHARED_STALL'  // 共用個室
    });

    /**
     * エージェントの状態
     * @readonly
     * @enum {string}
     */
    const AgentState = Object.freeze({
        WORKING: 'WORKING',
        MOVING: 'MOVING',
        WAITING: 'WAITING',
        USING: 'USING',
        DONE: 'DONE'
    });

    /**
     * トイレ設備の状態
     * @readonly
     * @enum {string}
     */
    const ToiletState = Object.freeze({
        VACANT: 'VACANT',     // 空き
        OCCUPIED: 'OCCUPIED', // 使用中
        CLEANING: 'CLEANING'  // 交代中
    });

    /**
     * 不変のデフォルト設定値（HTML初期値と完全一致）
     * @readonly
     */
    const DefaultConfig = Object.freeze({
        maleUrinals: 3,
        maleStalls: 3,
        sharedStalls: 1,
        femaleStalls: 5,

        totalAgents: 500,
        genderRatio: 60, // 男性比率 (%)

        arrivalPattern: 'steady', // 'steady' | 'burst'
        frequencyMultiplier: 1.0,
        visitsLightPerDay: 6.5,
        visitsHeavyPerDay: 1.0,
        burstDurationMinutes: 20,
        burstShape: 'early',

        speed: 100,

        durationMaleLight: 30,
        durationMaleHeavy: 300,
        durationFemaleLight: 90,
        durationFemaleHeavy: 300,
        intervalUrinal: 5,
        intervalStall: 10,

        CV_LIGHT: 0.4,
        CV_HEAVY: 0.8,
        MAX_USAGE_DURATION: 1800,
        ACTIVE_HOURS: 16
    });

    /**
     * 施設係数のプリセット
     * @readonly
     */
    const FrequencyPresets = Object.freeze({
        LOW: { label: '控えめ（長距離バス・車両内など）', value: 0.5 },
        NORMAL: { label: '標準（オフィス・一般店舗など）', value: 1.0 },
        MODERATE: { label: 'やや高め（商業施設・病院・開演前など）', value: 1.5 },
        HIGH: { label: '集中（駅・交通拠点・ハーフタイムなど）', value: 2.0 },
        VERY_HIGH: { label: '高集中（学校休み時間・劇場幕間など）', value: 3.0 },
        EXTREME: { label: '極度集中（終映直後・一斉退場など）', value: 5.0 }
    });

    /**
     * イベント・幕間ラッシュのピーク波形プリセット
     * @readonly
     */
    const BurstShapePresets = Object.freeze({
        early: { label: '序盤集中（幕間・休み時間型）', alpha: 2, beta: 5 },
        center: { label: '中央ピーク（開場〜開演型）', alpha: 3, beta: 3 },
        uniform: { label: '均等集中（一定レート型）', alpha: 1, beta: 1 }
    });

    /**
     * ワンクリックで試せるシナリオプリセット（全13パターン）
     * @readonly
     */
    const ScenarioPresets = Object.freeze({
        office: {
            id: 'office',
            category: 'steady',
            label: 'オフィス（標準）',
            description: '一般的な中規模オフィスフロア（500人・男性60%・通常頻度）',
            config: {
                maleUrinals: 3,
                maleStalls: 3,
                sharedStalls: 1,
                femaleStalls: 5,
                totalAgents: 500,
                genderRatio: 60,
                arrivalPattern: 'steady',
                frequencyMultiplier: 1.0
            }
        },
        small_cafe: {
            id: 'small_cafe',
            category: 'steady',
            label: '飲食店・小規模店舗',
            description: 'カフェ・レストラン・小規模クリニック等の少人数施設（60人・男女ほぼ半々）',
            config: {
                maleUrinals: 1,
                maleStalls: 1,
                sharedStalls: 1,
                femaleStalls: 1,
                totalAgents: 60,
                genderRatio: 45,
                arrivalPattern: 'steady',
                frequencyMultiplier: 1.2
            }
        },
        mall: {
            id: 'mall',
            category: 'steady',
            label: '商業施設・百貨店',
            description: '女性来客が多いショッピングモール・百貨店（600人・女性65%）',
            config: {
                maleUrinals: 3,
                maleStalls: 2,
                sharedStalls: 1,
                femaleStalls: 6,
                totalAgents: 600,
                genderRatio: 35,
                arrivalPattern: 'steady',
                frequencyMultiplier: 1.5
            }
        },
        hospital: {
            id: 'hospital',
            category: 'steady',
            label: '病院・外来待合',
            description: '高齢者・介助利用も多く共用個室多め・利用時間やや長め（400人）',
            config: {
                maleUrinals: 3,
                maleStalls: 2,
                sharedStalls: 3,
                femaleStalls: 5,
                totalAgents: 400,
                genderRatio: 45,
                arrivalPattern: 'steady',
                frequencyMultiplier: 1.2,
                durationMaleLight: 40,
                durationMaleHeavy: 330,
                durationFemaleLight: 110,
                durationFemaleHeavy: 330
            }
        },
        station: {
            id: 'station',
            category: 'steady',
            label: '駅・交通拠点',
            description: '乗降客が多く回転率が高い駅構内ラッシュ（1000人・2.0倍）',
            config: {
                maleUrinals: 5,
                maleStalls: 3,
                sharedStalls: 2,
                femaleStalls: 5,
                totalAgents: 1000,
                genderRatio: 55,
                arrivalPattern: 'steady',
                frequencyMultiplier: 2.0
            }
        },
        highway_sa: {
            id: 'highway_sa',
            category: 'steady',
            label: '高速道路SA・道の駅',
            description: '長距離移動や観光バス利用で利用頻度が高いサービスエリア（900人・2.5倍）',
            config: {
                maleUrinals: 8,
                maleStalls: 4,
                sharedStalls: 2,
                femaleStalls: 10,
                totalAgents: 900,
                genderRatio: 55,
                arrivalPattern: 'steady',
                frequencyMultiplier: 2.5
            }
        },
        shinkansen: {
            id: 'shinkansen',
            category: 'steady',
            label: '新幹線・車両デッキ',
            description: '2両分を担当する新幹線デッキ標準構成（160人・小便1/共用1/女性1・やや控えめ頻度）',
            config: {
                maleUrinals: 1,
                maleStalls: 0,
                sharedStalls: 1,
                femaleStalls: 1,
                totalAgents: 160,
                genderRatio: 60,
                arrivalPattern: 'steady',
                frequencyMultiplier: 0.8,
                durationMaleLight: 35,
                durationMaleHeavy: 300,
                durationFemaleLight: 100,
                durationFemaleHeavy: 300,
                intervalUrinal: 8,
                intervalStall: 15
            }
        },
        allgender: {
            id: 'allgender',
            category: 'steady',
            label: 'オールジェンダー重視',
            description: '男女共用の個室を多く配置した最新レイアウト（500人・共用6室）',
            config: {
                maleUrinals: 3,
                maleStalls: 1,
                sharedStalls: 6,
                femaleStalls: 2,
                totalAgents: 500,
                genderRatio: 50,
                arrivalPattern: 'steady',
                frequencyMultiplier: 2.0
            }
        },
        school: {
            id: 'school',
            category: 'burst',
            label: '学校・休み時間',
            description: '10分間の休み時間に序盤集中で殺到する校舎フロア（300人・高集中 3.0倍）',
            config: {
                maleUrinals: 4,
                maleStalls: 2,
                sharedStalls: 1,
                femaleStalls: 6,
                totalAgents: 300,
                genderRatio: 50,
                arrivalPattern: 'burst',
                frequencyMultiplier: 3.0,
                burstDurationMinutes: 10,
                burstShape: 'early'
            }
        },
        cinema: {
            id: 'cinema',
            category: 'burst',
            label: '映画館・終映後',
            description: '上映終了直後の15分間に一斉退場・集中するシネコン（400人・3.5倍）',
            config: {
                maleUrinals: 5,
                maleStalls: 2,
                sharedStalls: 1,
                femaleStalls: 8,
                totalAgents: 400,
                genderRatio: 45,
                arrivalPattern: 'burst',
                frequencyMultiplier: 3.5,
                burstDurationMinutes: 15,
                burstShape: 'early'
            }
        },
        theater: {
            id: 'theater',
            category: 'burst',
            label: '劇場・ライブ幕間',
            description: '20分間の幕間に女性多めで集中する大型ホール（800人・女性60%・2.5倍）',
            config: {
                maleUrinals: 6,
                maleStalls: 2,
                sharedStalls: 1,
                femaleStalls: 12,
                totalAgents: 800,
                genderRatio: 40,
                arrivalPattern: 'burst',
                frequencyMultiplier: 2.5,
                burstDurationMinutes: 20,
                burstShape: 'early'
            }
        },
        stadium: {
            id: 'stadium',
            category: 'burst',
            label: 'スタジアム・ハーフタイム',
            description: '15分間のハーフタイムに大規模観客が集中（2000人・男性65%・集中 2.0倍）',
            config: {
                maleUrinals: 16,
                maleStalls: 6,
                sharedStalls: 2,
                femaleStalls: 14,
                totalAgents: 2000,
                genderRatio: 65,
                arrivalPattern: 'burst',
                frequencyMultiplier: 2.0,
                burstDurationMinutes: 15,
                burstShape: 'early'
            }
        },
        seminar: {
            id: 'seminar',
            category: 'burst',
            label: '国際会議・講演開演前',
            description: '開場〜開演前30分間に中央ピークで集まるコンベンション（600人・やや高め 1.5倍）',
            config: {
                maleUrinals: 6,
                maleStalls: 3,
                sharedStalls: 1,
                femaleStalls: 6,
                totalAgents: 600,
                genderRatio: 65,
                arrivalPattern: 'burst',
                frequencyMultiplier: 1.5,
                burstDurationMinutes: 30,
                burstShape: 'center'
            }
        }
    });

    /**
     * URL共有用パラメータマッピングと範囲クランプ仕様
     * @readonly
     */
    const UrlParamMap = Object.freeze([
        { param: 'mu', key: 'maleUrinals', min: 0, max: 50, integer: true },
        { param: 'ms', key: 'maleStalls', min: 0, max: 50, integer: true },
        { param: 'ss', key: 'sharedStalls', min: 0, max: 50, integer: true },
        { param: 'fs', key: 'femaleStalls', min: 0, max: 50, integer: true },
        { param: 'n', key: 'totalAgents', min: 0, max: 5000, integer: true },
        { param: 'gr', key: 'genderRatio', min: 0, max: 100, integer: true },
        { param: 'fm', key: 'frequencyMultiplier', min: 0.5, max: 10.0, integer: false },
        { param: 'vl', key: 'visitsLightPerDay', min: 0, max: 30, integer: false },
        { param: 'vh', key: 'visitsHeavyPerDay', min: 0, max: 20, integer: false },
        { param: 'bd', key: 'burstDurationMinutes', min: 5, max: 120, integer: true },
        { param: 'dml', key: 'durationMaleLight', min: 1, max: 1200, integer: true },
        { param: 'dmh', key: 'durationMaleHeavy', min: 1, max: 1200, integer: true },
        { param: 'dfl', key: 'durationFemaleLight', min: 1, max: 1200, integer: true },
        { param: 'dfh', key: 'durationFemaleHeavy', min: 1, max: 1200, integer: true },
        { param: 'iu', key: 'intervalUrinal', min: 0, max: 120, integer: true },
        { param: 'is', key: 'intervalStall', min: 0, max: 120, integer: true },
        { param: 'sp', key: 'speed', min: 1, max: 500, integer: true }
    ]);

    /**
     * 最適化モードのデフォルト設定
     * @readonly
     */
    const OptimizerDefaults = Object.freeze({
        maxWaitSeconds: 60,
        metric: 'p95',
        precision: 'standard',
        maxFixturesPerType: 50
    });

    /**
     * 最適化の探索精度プリセット
     * @readonly
     */
    const OptimizerPrecisionPresets = Object.freeze({
        fast: { label: '高速（2時間 × 2試行）', durationSeconds: 7200, trials: 2 },
        standard: { label: '標準（4時間 × 3試行）', durationSeconds: 14400, trials: 3 },
        high: { label: '高精度（8時間 × 5試行）', durationSeconds: 28800, trials: 5 }
    });

    /**
     * 切断対数正規分布の数値計算ユーティリティ
     */
    const DistributionUtils = {
        erf(x) {
            const sign = x < 0 ? -1 : 1;
            const absX = Math.abs(x);
            const t = 1 / (1 + 0.3275911 * absX);
            const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-absX * absX);
            return sign * y;
        },

        normalCdf(z) {
            return 0.5 * (1 + DistributionUtils.erf(z / Math.SQRT2));
        },

        /**
         * 切断上限 maxVal 以下での期待値が targetMean と一致する対数正規パラメータ (mu, sigma) を逆算
         */
        solveTruncatedLogNormalParams(targetMean, cv, maxVal) {
            const safeMax = Math.max(2, Number(maxVal) || 1800);
            const safeTarget = Math.max(1, Math.min(safeMax * 0.98, Number(targetMean) || 1));
            const safeCv = Math.max(0.05, Number(cv) || 0.4);
            const sigma2 = Math.log(1 + safeCv * safeCv);
            const sigma = Math.sqrt(sigma2);
            const lnU = Math.log(safeMax);

            const truncatedMean = (mu) => {
                const z1 = (lnU - mu - sigma2) / sigma;
                const z0 = (lnU - mu) / sigma;
                const p0 = DistributionUtils.normalCdf(z0);
                if (p0 <= 1e-12) return safeMax * 0.5;
                const p1 = DistributionUtils.normalCdf(z1);
                return Math.exp(mu + sigma2 / 2) * (p1 / p0);
            };

            let lo = Math.log(safeTarget) - sigma2 - 4;
            let hi = lnU + 4;
            for (let i = 0; i < 32; i++) {
                const mid = 0.5 * (lo + hi);
                if (truncatedMean(mid) < safeTarget) lo = mid;
                else hi = mid;
            }
            const mu = 0.5 * (lo + hi);
            const normZ = Math.max(1e-12, DistributionUtils.normalCdf((lnU - mu) / sigma));

            return { mu, sigma, maxVal: safeMax, normZ };
        },

        truncatedLogNormalPdf(x, params) {
            if (x <= 0 || x > params.maxVal) return 0;
            const { mu, sigma, normZ } = params;
            const coeff = 1 / (x * sigma * Math.sqrt(2 * Math.PI));
            const exponent = -Math.pow(Math.log(x) - mu, 2) / (2 * sigma * sigma);
            return (coeff * Math.exp(exponent)) / normZ;
        },

        /**
         * 正の整数パラメータ (alpha, beta) に対する Beta 分布の確率密度関数
         * @param {number} u
         * @param {number} alpha
         * @param {number} beta
         * @returns {number}
         */
        betaPdf(u, alpha, beta) {
            if (u < 0 || u > 1) return 0;
            if (alpha === 1 && beta === 1) return 1;
            if ((u === 0 && alpha > 1) || (u === 1 && beta > 1)) return 0;
            const fact = (n) => {
                let res = 1;
                for (let i = 2; i <= n; i++) res *= i;
                return res;
            };
            const invBeta = fact(alpha + beta - 1) / (fact(alpha - 1) * fact(beta - 1));
            return invBeta * Math.pow(u, alpha - 1) * Math.pow(1 - u, beta - 1);
        }
    };

    ns.Gender = Gender;
    ns.ToiletType = ToiletType;
    ns.AgentState = AgentState;
    ns.ToiletState = ToiletState;
    ns.DefaultConfig = DefaultConfig;
    ns.FrequencyPresets = FrequencyPresets;
    ns.BurstShapePresets = BurstShapePresets;
    ns.ScenarioPresets = ScenarioPresets;
    ns.UrlParamMap = UrlParamMap;
    ns.OptimizerDefaults = OptimizerDefaults;
    ns.OptimizerPrecisionPresets = OptimizerPrecisionPresets;
    ns.DistributionUtils = DistributionUtils;
})(window.ToiletSim = window.ToiletSim || {});
