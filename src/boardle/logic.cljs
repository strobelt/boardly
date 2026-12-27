(ns boardle.logic
  (:require [clojure.string :as str]))

(def max-guesses 5)

(def site-url "https://boardle.app/")

(def guess-attrs
  {:rank          "Rank"
   :minplayers    "Min Players"
   :maxplayers    "Max Players"
   :playingtime   "Play Time"
   :weight        "Weight"
   :yearpublished "Year"})

(def attribute-order [:rank :minplayers :maxplayers :playingtime :weight :yearpublished])

;; 32-bit FNV-1a. Signed on purpose so it matches the JavaScript helper used by
;; the data scripts; `mod` is floor-mod in ClojureScript.
(defn date-hash [s]
  (loop [i 0 h 2166136261]
    (if (< i (.-length s))
      (recur (inc i)
             (js/Math.imul (bit-xor h (.charCodeAt s i)) 16777619))
      h)))

;; Challenge links use a token instead of the raw BoardGameGeek id so that the
;; answer is not visible in the URL. The salt is not a secret, but the token is
;; still opaque enough not to give the game away at a glance.
(defn challenge-token-for [salt game]
  (let [hash (date-hash (str salt (:id game)))]
    (.toString (unsigned-bit-shift-right hash 0) 36)))

(defn challenge-token [game]
  (challenge-token-for "boardle:challenge:" game))

(defn game-for-challenge-token [games token]
  (when (and (seq games) (seq token))
    (first (filter #(or (= token (challenge-token %))
                        ;; Links shared before the Boardle rename still work.
                        (= token (challenge-token-for "boardly:challenge:" %)))
                   games))))

(defonce brt-date-formatter
  (js/Intl.DateTimeFormat.
   "en-US"
   #js {:timeZone "America/Sao_Paulo"
        :year "numeric"
        :month "2-digit"
        :day "2-digit"}))

(defn brt-date []
  (let [parts (.formatToParts brt-date-formatter (js/Date.))
        part-value (fn [type]
                     (some (fn [part]
                             (when (= type (.-type part))
                               (.-value part)))
                           (array-seq parts)))]
    (str (part-value "year") "-"
         (part-value "month") "-"
         (part-value "day"))))

(defn daily-game-for [games schedule date]
  (when (seq games)
    (let [scheduled (get schedule date)
          game (when scheduled
                 (first (filter #(= (:id %) scheduled) games)))
          active (vec (remove :archived games))
          pool (if (seq active) active games)]
      (or game
          (nth pool (mod (date-hash (str "boardle:" date)) (count pool)))))))

;; The daily puzzle should not be swapped out from under a player when the BRT
;; date changes at midnight. A puzzle that is already underway (or finished)
;; stays on screen until the player starts the new daily themselves.
(defn carried-over-daily?
  [{:keys [puzzle-date today mode custom? archive-date]}]
  (boolean
   (and (= mode :daily)
        (not custom?)
        (nil? archive-date)
        puzzle-date
        today
        (neg? (compare puzzle-date today)))))

(defn keep-started-daily?
  [{:keys [guesses endgame hint gave-up?] :as state}]
  (boolean
   (and (carried-over-daily? state)
        (or (seq guesses) endgame hint gave-up?))))

(defn weight-number [value]
  (let [number (js/parseFloat (str value))]
    (when-not (js/isNaN number) number)))

(defn weight-tenths [value]
  (when-let [number (weight-number value)]
    (js/Math.round (* number 10))))

(defn format-weight [value]
  (if-let [number (weight-number value)]
    (.toFixed number 1)
    value))

(defn display-value [attribute value]
  (if (= "Weight" attribute)
    (format-weight value)
    value))

(defn attribute-feedback [attribute value baseline]
  (let [weight? (= "Weight" attribute)
        missing? (or (nil? value) (nil? baseline)
                     (= "" value) (= "" baseline))]
    (if missing?
      {:arrow "⬜"}
      (let [v (if weight? (weight-tenths value) (int value))
            b (if weight? (weight-tenths baseline) (int baseline))
            rank? (= "Rank" attribute)]
        (cond
          (or (nil? v) (nil? b))
          {:arrow "⬜"}

          (= v b)
          {:arrow "✅" :title "Exact match"}

          rank?
          (let [better? (> v b)
                distance (js/Math.abs (- v b))
                label (cond
                        (<= distance 5) (if better? "Slightly better" "Slightly worse")
                        (<= distance 20) (if better? "Better rank" "Worse rank")
                        :else (if better? "Much better" "Much worse"))
                direction (if better? "better" "worse")
                number (if better? "smaller" "larger")]
            {:arrow (if better? "⬆️" "⬇️")
             :label label
             :title (str "The answer is " distance " place"
                         (when (not= distance 1) "s") " " direction
                         " (a " number " BGG rank number).")})

          :else
          (if (< v b)
            {:arrow "⬆️"
             :label "Higher"
             :title (str "The answer's "
                         (if weight? "weight" "value")
                         " is higher than this guess.")}
            {:arrow "⬇️"
             :label "Lower"
             :title (str "The answer's "
                         (if weight? "weight" "value")
                         " is lower than this guess.")}))))))

(defn duplicate-guess? [guesses game]
  (boolean (some #(= (:id %) (:id game)) guesses)))

(defn windows-platform? [platform user-agent]
  (let [combined (str platform " " user-agent)]
    (boolean (some #(str/includes? combined %)
                   ["Windows" "Win32" "Win64" "WinCE"]))))

(defn share-cell [attribute value baseline]
  (let [arrow (:arrow (attribute-feedback attribute value baseline))]
    (case arrow
      "✅" "🟩"
      "⬆️" "🔼"
      "⬇️" "🔽"
      "⬜")))

(defn share-text [{:keys [date mode guesses game result hint-used? gave-up? url]}]
  (let [rows (for [guess guesses]
               (apply str (for [attribute attribute-order]
                            (share-cell (get guess-attrs attribute)
                                        (get guess attribute)
                                        (get game attribute)))))
        header (if (= mode :daily)
                 (str "Boardle " date)
                 "Boardle · Free play")
        outcome (case result
                  :won (str "Solved in " (count guesses) "/" max-guesses
                            (when hint-used? " (with hint)"))
                  :lost (if gave-up? "Gave up" (str "X/" max-guesses))
                  "")]
    (str header "\n"
         (str/join "\n" rows) "\n"
         outcome "\n"
         (or url site-url))))

(defn past-dates [schedule today]
  (->> (keys schedule)
       (filter #(neg? (compare % today)))
       (sort #(compare %2 %1))
       vec))

(defonce month-formatter
  (js/Intl.DateTimeFormat.
   "en-US"
   #js {:timeZone "UTC"
        :month "long"
        :year "numeric"}))

(defn month-label [date]
  (.format month-formatter (js/Date. (str date "T12:00:00Z"))))

(defn day-of-month [date]
  (.getUTCDate (js/Date. (str date "T12:00:00Z"))))

(defn matched-attribute? [guesses game attribute]
  (boolean (some #(= (get % attribute) (get game attribute)) guesses)))

(def theme-chip-limit 4)

(defn ordered-themes
  "Distinct themes with shared themes first, so the collapsed chip row always
  keeps the useful feedback visible."
  [themes baseline]
  (let [matches (set baseline)
        unique (vec (distinct themes))]
    (vec (concat (filter #(contains? matches %) unique)
                 (remove #(contains? matches %) unique)))))

(defn hint-candidates [game guesses]
  (let [seen-themes (set (mapcat :themes guesses))
        answer-themes (vec (remove seen-themes (:themes game)))
        theme (when (seq answer-themes) (rand-nth answer-themes))
        weight-seen? (boolean (some #(= (weight-tenths (:weight %))
                                        (weight-tenths (:weight game)))
                                    guesses))]
    (cond-> []
      (not (matched-attribute? guesses game :yearpublished))
      (conj {:key :yearpublished
             :label "Year"
             :text (str "Published in " (:yearpublished game) ".")})

      (not (matched-attribute? guesses game :minplayers))
      (conj {:key :minplayers
             :label "Players"
             :text (str "Supports " (:minplayers game) "–" (:maxplayers game) " players.")})

      (not (matched-attribute? guesses game :playingtime))
      (conj {:key :playingtime
             :label "Play Time"
             :text (str "Plays in about " (:playingtime game) " minutes.")})

      (not weight-seen?)
      (conj {:key :weight
             :label "Weight"
             :text (str "Has a BGG weight of " (format-weight (:weight game)) " / 5.")})

      theme
      (conj {:key :theme
             :label "Theme"
             :text (str "Is a “" theme "” game.")}))))

(defn pick-hint [game guesses]
  (when-let [candidates (seq (hint-candidates game guesses))]
    (rand-nth (vec candidates))))

(defn previous-date [date]
  (let [d (js/Date. (str date "T12:00:00Z"))]
    (.setUTCDate d (dec (.getUTCDate d)))
    (.slice (.toISOString d) 0 10)))

(def default-stats
  {:played 0
   :wins 0
   :streak 0
   :max-streak 0
   :distribution [0 0 0 0 0]
   :last-date nil
   :last-won-date nil})

(defn updated-stats [stats {:keys [date result guess-count]}]
  (if (= date (:last-date stats))
    stats
    (let [won? (= result :won)
          distribution (if (and won? (<= 1 guess-count max-guesses))
                         (update (:distribution stats) (dec guess-count) inc)
                         (:distribution stats))
          streak (if won?
                   (if (= (:last-won-date stats) (previous-date date))
                     (inc (:streak stats))
                     1)
                   0)]
      (cond-> (-> stats
                  (update :played inc)
                  (assoc :streak streak
                         :max-streak (max (:max-streak stats) streak)
                         :distribution distribution
                         :last-date date))
        won? (update :wins inc)
        won? (assoc :last-won-date date)))))

(defn pad2 [n]
  (.padStart (str n) 2 "0"))

(defn format-countdown [total-seconds]
  (let [s (max 0 (int total-seconds))
        hours (quot s 3600)
        minutes (quot (rem s 3600) 60)
        seconds (rem s 60)]
    (str (pad2 hours) ":" (pad2 minutes) ":" (pad2 seconds))))

(defonce brt-time-formatter
  (js/Intl.DateTimeFormat.
   "en-GB"
   #js {:timeZone "America/Sao_Paulo"
        :hour "2-digit"
        :minute "2-digit"
        :second "2-digit"
        :hour12 false}))

(defn brt-time-parts []
  (let [parts (.formatToParts brt-time-formatter (js/Date.))]
    (reduce (fn [acc part]
              (if (= "literal" (.-type part))
                acc
                (assoc acc (keyword (.-type part)) (js/parseInt (.-value part)))))
            {}
            (array-seq parts))))

(defn seconds-until-brt-midnight []
  (let [{:keys [hour minute second]} (brt-time-parts)]
    (- 86400 (+ (* hour 3600) (* minute 60) second))))
