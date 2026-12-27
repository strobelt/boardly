(ns boardle.logic-test
  (:require [cljs.reader :as reader]
            [cljs.test :refer [deftest is testing]]
            [boardle.logic :as logic]))

(def node-fs (js/require "node:fs"))
(def node-path (js/require "node:path"))

(defn read-data-file [name]
  (reader/read-string
   (.readFileSync node-fs
                  (node-path.join (js/process.cwd) "public" "data" name)
                  "utf8")))

(def sample-games
  [{:id "a" :name "A"}
   {:id "b" :name "B"}
   {:id "c" :name "C"}])

(deftest date-hash-is-stable
  (is (= 2098391826 (logic/date-hash "boardle:2026-12-07")))
  (is (= -1823353267 (logic/date-hash "boardle:2025-01-01"))))

(deftest brt-date-is-iso
  (is (re-matches #"\d{4}-\d{2}-\d{2}" (logic/brt-date))))

(deftest challenge-tokens-hide-the-game-id
  (let [game {:id "266810" :name "Paladins of the West Kingdom"}
        token (logic/challenge-token game)]
    (is (re-matches #"[0-9a-z]+" token))
    (is (not (.includes token (:id game))))
    (is (= game (logic/game-for-challenge-token [game] token)))
    (is (= game (logic/game-for-challenge-token [game] "soqrvc")))
    (is (nil? (logic/game-for-challenge-token [game] "not-a-token")))
    (is (nil? (logic/game-for-challenge-token [] token)))))

(deftest daily-game-prefers-the-schedule
  (is (= "b" (:id (logic/daily-game-for sample-games
                                       {"2026-12-07" "b"}
                                       "2026-12-07")))))

(deftest daily-game-falls-back-to-the-hash
  (is (= "a" (:id (logic/daily-game-for sample-games {} "2026-12-07"))))
  (is (nil? (logic/daily-game-for [] {} "2026-12-07"))))

(deftest archived-games-are-not-chosen-for-new-dates
  (let [games [{:id "a"} {:id "b"} {:id "c" :archived true}]
        picked (logic/daily-game-for games {} "2026-12-07")]
    (is (not= "c" (:id picked)))))

(deftest rank-feedback-is-explicit
  (testing "exact match"
    (is (= "✅" (:arrow (logic/attribute-feedback "Rank" "10" "10")))))
  (testing "the answer is ranked better"
    (is (= "⬆️" (:arrow (logic/attribute-feedback "Rank" "20" "10"))))
    (is (= "Better rank" (:label (logic/attribute-feedback "Rank" "20" "10")))))
  (testing "small rank differences use a slightly band"
    (is (= "Slightly better" (:label (logic/attribute-feedback "Rank" "20" "15"))))
    (is (= "Slightly worse" (:label (logic/attribute-feedback "Rank" "15" "20")))))
  (testing "large rank differences use a much band"
    (is (= "Much better" (:label (logic/attribute-feedback "Rank" "60" "10"))))
    (is (= "Much worse" (:label (logic/attribute-feedback "Rank" "10" "60"))))))

(deftest other-feedback-uses-higher-and-lower
  (is (= "⬆️" (:arrow (logic/attribute-feedback "Year" "2010" "2020"))))
  (is (= "Higher" (:label (logic/attribute-feedback "Year" "2010" "2020"))))
  (is (= "⬇️" (:arrow (logic/attribute-feedback "Year" "2020" "2010"))))
  (is (= "Lower" (:label (logic/attribute-feedback "Year" "2020" "2010")))))

(deftest weight-feedback-compares-one-decimal-place
  (is (= "✅" (:arrow (logic/attribute-feedback "Weight" "3.84" "3.82"))))
  (is (= "✅" (:arrow (logic/attribute-feedback "Weight" "3.80" "3.84"))))
  (is (= "⬆️" (:arrow (logic/attribute-feedback "Weight" "3.2" "3.8"))))
  (is (= "⬇️" (:arrow (logic/attribute-feedback "Weight" "4.1" "3.5"))))
  (is (= "3.9" (logic/format-weight "3.8578")))
  (is (= "3.0" (logic/format-weight "3")))
  (is (= "not-a-number" (logic/format-weight "not-a-number")))
  (is (= "3.9" (logic/display-value "Weight" "3.8578")))
  (is (= "2018" (logic/display-value "Year" "2018")))
  (is (= 6 (count logic/attribute-order)))
  (is (contains? (set logic/attribute-order) :weight)))

(deftest duplicate-guesses-are-detected
  (is (logic/duplicate-guess? [{:id "a"}] {:id "a"}))
  (is (not (logic/duplicate-guess? [{:id "a"}] {:id "b"}))))

(deftest share-text-does-not-spoil-the-answer
  (let [game {:id "a" :name "Secret" :rank "10" :minplayers "2" :maxplayers "4"
              :playingtime "60" :weight "3.4" :yearpublished "2020"}
        guesses [{:id "b" :name "Guess" :rank "20" :minplayers "2" :maxplayers "4"
                  :playingtime "90" :weight "2.8" :yearpublished "2010"}]
        text (logic/share-text {:date "2026-12-07"
                                :mode :daily
                                :guesses guesses
                                :game game
                                :result :won
                                :hint-used? false
                                :gave-up? false})]
    (is (.includes text "Boardle 2026-12-07"))
    (is (.includes text "🟩"))
    (is (.includes text "Solved in 1/5"))
    (is (not (.includes text "Secret")))))

(deftest share-text-uses-the-play-url
  (let [text (logic/share-text {:date "2026-12-06"
                                :mode :daily
                                :guesses []
                                :game {}
                                :result :lost
                                :url "https://example.com/?d=2026-12-06"})]
    (is (.includes text "https://example.com/?d=2026-12-06"))))

(deftest windows-platforms-skip-the-native-share-sheet
  (is (logic/windows-platform? "Windows" "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"))
  (is (logic/windows-platform? nil "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"))
  (is (logic/windows-platform? "Win32" "Mozilla/5.0 (X11; Linux x86_64)"))
  (is (not (logic/windows-platform? "macOS" "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0)")))
  (is (not (logic/windows-platform? "Linux x86_64" "Mozilla/5.0 (X11; Linux x86_64)")))
  (is (not (logic/windows-platform? nil nil))))

(deftest past-dates-exclude-today-and-future
  (let [schedule {"2026-12-05" "a"
                  "2026-12-06" "b"
                  "2026-12-07" "c"
                  "2026-12-08" "d"}]
    (is (= ["2026-12-06" "2026-12-05"]
           (logic/past-dates schedule "2026-12-07")))
    (is (= [] (logic/past-dates schedule "2025-01-01")))))

(deftest archive-date-labels
  (is (= "December 2026" (logic/month-label "2026-12-07")))
  (is (= 7 (logic/day-of-month "2026-12-07"))))

(deftest stats-track-streaks-and-distribution
  (let [first-win (logic/updated-stats logic/default-stats
                                       {:date "2026-12-07" :result :won :guess-count 3})
        next-day-win (logic/updated-stats first-win
                                         {:date "2026-12-08" :result :won :guess-count 2})
        skipped-win (logic/updated-stats next-day-win
                                        {:date "2026-12-10" :result :won :guess-count 1})
        loss (logic/updated-stats skipped-win
                                  {:date "2026-12-11" :result :lost :guess-count 5})
        duplicate (logic/updated-stats loss
                                       {:date "2026-12-11" :result :lost :guess-count 5})]
    (is (= 1 (:played first-win)))
    (is (= 1 (:wins first-win)))
    (is (= 1 (:streak first-win)))
    (is (= [0 0 1 0 0] (:distribution first-win)))
    (is (= 2 (:streak next-day-win)))
    (is (= 1 (:streak skipped-win)))
    (is (= 0 (:streak loss)))
    (is (= 4 (:played loss)))
    (is (= loss duplicate))))

(deftest countdown-formatting
  (is (= "00:00:00" (logic/format-countdown 0)))
  (is (= "01:01:01" (logic/format-countdown 3661)))
  (is (= "00:00:00" (logic/format-countdown -5))))

(deftest previous-date-crosses-months-and-years
  (is (= "2025-12-31" (logic/previous-date "2026-01-01")))
  (is (= "2026-02-28" (logic/previous-date "2026-03-01"))))

(deftest kept-daily-puzzles-survive-midnight
  (let [state {:puzzle-date "2026-12-14" :today "2026-12-15"
               :mode :daily :custom? false :archive-date nil}]
    (testing "a started puzzle keeps playing after the date rolls over"
      (is (logic/carried-over-daily? state))
      (is (logic/keep-started-daily? (assoc state :guesses [{:id "a"}])))
      (is (logic/keep-started-daily? (assoc state :endgame :won)))
      (is (logic/keep-started-daily? (assoc state :hint {:key :minplayers})))
      (is (logic/keep-started-daily? (assoc state :gave-up? true))))
    (testing "a puzzle that was never started rolls over normally"
      (is (not (logic/keep-started-daily? (assoc state :guesses [])))))
    (testing "only the active, current daily can be carried over"
      (is (not (logic/keep-started-daily?
                (assoc state :guesses [{:id "a"}] :today "2026-12-14"))))
      (is (not (logic/keep-started-daily?
                (assoc state :guesses [{:id "a"}] :mode :free))))
      (is (not (logic/keep-started-daily?
                (assoc state :guesses [{:id "a"}] :custom? true))))
      (is (not (logic/keep-started-daily?
                (assoc state :guesses [{:id "a"}] :archive-date "2026-12-01")))))
    (testing "a later puzzle date is not treated as carried over"
      (is (not (logic/carried-over-daily?
                (assoc state :puzzle-date "2026-12-16")))))))

(deftest hints-avoid-known-facts
  (let [game {:id "a" :yearpublished "2020" :minplayers "2" :maxplayers "4"
              :playingtime "60" :weight "3.4"
              :themes ["Deck Building" "Drafting"]}
        candidates (logic/hint-candidates game [{:id "b" :yearpublished "2020"}])
        keys (set (map :key candidates))]
    (is (not (contains? keys :yearpublished)))
    (is (contains? keys :minplayers))
    (is (contains? keys :playingtime))
    (is (contains? keys :weight))
    (is (contains? keys :theme))))

(deftest hints-use-enriched-themes
  (let [game {:id "a" :themes ["Post-Napoleonic" "England"]}
        candidates (logic/hint-candidates game [{:id "b" :themes ["Medieval"]}])
        theme-hint (first (filter #(= :theme (:key %)) candidates))]
    (is (some? theme-hint))
    (is (or (.includes (:text theme-hint) "Post-Napoleonic")
            (.includes (:text theme-hint) "England")))))

(deftest theme-chips-put-shared-themes-first
  (is (= ["England" "Post-Napoleonic" "Regency Era"]
         (logic/ordered-themes
          ["Post-Napoleonic" "England" "Regency Era"]
          ["England"])))
  (is (= ["Economic" "Trains"]
         (logic/ordered-themes ["Economic" "Economic" "Trains"] nil)))
  (is (= ["Food / Cooking" "Economic"]
         (logic/ordered-themes ["Economic" "Food / Cooking"]
                               ["Food / Cooking"]))))

(deftest real-data-files-parse
  (let [games (read-data-file "games.edn")
        schedule (read-data-file "daily.edn")
        game-ids (set (map :id games))]
    (is (= 100 (count games)))
    (is (every? #(and (:id %) (:name %) (:rank %) (:thumbnail %) (:image %)
                      (:weight %) (seq (:categories %)) (seq (:families %))
                      (seq (:themes %)))
                games))
    (is (>= (count schedule) 1000))
    (is (contains? schedule "2026-12-07"))
    (is (every? game-ids (vals schedule)))
    (is (= (count games) (count (set (map logic/challenge-token games)))))))

(deftest theme-data-includes-curated-family-overlap
  (let [games (read-data-file "games.edn")
        by-id (into {} (map (juxt :id identity) games))
        theme-set #(set (:themes (get by-id %)))]
    (is (contains? (theme-set "231733") "Post-Napoleonic"))
    (is (contains? (theme-set "231733") "England"))
    (is (contains? (theme-set "231733") "Regency Era"))
    (is (contains? (theme-set "231733") "Love / Romance"))
    (is (contains? (theme-set "224517") "Industrial Revolution"))
    (is (contains? (theme-set "224517") "Canals"))
    (is (not (contains? (theme-set "231733") "Tableau Building")))
    (is (not (contains? (theme-set "231733") "Kickstarter")))
    (is (not (contains? (theme-set "224517") "Components: Map (Regional scale)")))))

