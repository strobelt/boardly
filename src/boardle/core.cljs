(ns boardle.core
  (:require [reagent.core :as r :refer [atom]]
            [reagent.dom :as d]
            [cljs.reader :as reader]
            [clojure.string :as str]
            ["react-select/creatable" :default Select]
            [boardle.logic :as logic]
            [boardle.analytics :as analytics]
            [boardle.sync :as sync]
            [boardle.validation :as validation]))

;; ---------------------------------------------------------------------------
;; State

(def games (atom []))
(def daily-schedule (atom {}))
(def data-state (atom :loading))
(def load-error (atom nil))

(def guesses (atom []))
(def endgame-state (atom nil))
(def modal-open? (atom false))
(def stats-open? (atom false))
(def gave-up? (atom false))
(def hint (atom nil))
(def guess-error (atom nil))
(def share-status (atom nil))
(def custom-game? (atom false))
(def archive-date (atom nil))
(def archive-open? (atom false))
(def result-image-url (atom nil))
(def image-open? (atom false))
(def expanded-themes (atom #{}))

(def daily-date (atom (logic/brt-date)))
(def today-date (atom @daily-date))
(def daily-storage-key "boardle-daily")
(def stats-storage-key "boardle-stats")
(def prefs-updated-storage-key "boardle-prefs-updated")
(def max-guesses logic/max-guesses)

(declare schedule-sync! touch-preferences! sync-now! adopt-account!
         init-auth! handle-auth-url-tokens!)

;; ---------------------------------------------------------------------------
;; Storage helpers

(defn safe-get-item [key]
  (try (.getItem js/localStorage key) (catch :default _ nil)))

(defn safe-set-item! [key value]
  (try (.setItem js/localStorage key value) (catch :default _ nil)))

(defn safe-remove-item! [key]
  (try (.removeItem js/localStorage key) (catch :default _ nil)))

(defn now-iso []
  (.toISOString (js/Date.)))

;; Accounts and cross-browser sync state.
(def auth-user (atom nil))
(def auth-modal-open? (atom false))
(def auth-view (atom :login))
(def auth-email (atom ""))
(def auth-username (atom ""))
(def auth-password (atom ""))
(def auth-confirm-password (atom ""))
(def auth-reset-token (atom nil))
(def auth-busy? (atom false))
(def auth-error (atom nil))
(def auth-message (atom nil))
(def auth-field-errors (atom {}))
(def auth-verify-ok? (atom true))
(def turnstile-token (atom nil))
(def turnstile-reset-key (atom 0))
(def turnstile-site-key (atom nil))
(def sync-status (atom :idle))
(def sync-timer (atom nil))
(def sync-in-flight? (atom false))
(def sync-dirty? (atom false))
(def applying-sync? (atom false))
(def adopt-pending? (atom false))
(def adopt-in-flight? (atom false))
(def preferences-updated-at (atom (safe-get-item prefs-updated-storage-key)))
(def sync-debounce-ms 700)

(def install-prompt (atom nil))
(def install-hint-dismissed?
  (atom (= "1" (safe-get-item "boardle-install-hint-dismissed"))))

;; Players who used the app under its old name keep their stats, daily progress,
;; theme, mode, and onboarding state.
(defn migrate-legacy-storage! []
  (doseq [suffix ["daily" "stats" "mode" "theme" "onboarded"]]
    (let [legacy-key (str "boardly-" suffix)
          new-key (str "boardle-" suffix)
          legacy-value (safe-get-item legacy-key)]
      (when (and (some? legacy-value)
                 (nil? (safe-get-item new-key)))
        (safe-set-item! new-key legacy-value)))))

(migrate-legacy-storage!)

(defn stored-mode []
  (if (= (safe-get-item "boardle-mode") "free") :free :daily))

(def mode (atom (stored-mode)))

(defn read-stats []
  (try
    (if-let [raw (safe-get-item stats-storage-key)]
      (merge logic/default-stats (reader/read-string raw))
      logic/default-stats)
    (catch :default _ logic/default-stats)))

(def stats (atom (read-stats)))

(defn write-stats! []
  (safe-set-item! stats-storage-key (pr-str @stats)))

(defn record-daily-result! [result guess-count]
  (when (and (= @mode :daily) (not @custom-game?) (nil? @archive-date))
    (let [next-stats (logic/updated-stats @stats {:date @daily-date
                                                  :result result
                                                  :guess-count guess-count})]
      (when (not= next-stats @stats)
        (reset! stats next-stats)
        (write-stats!)))))

;; ---------------------------------------------------------------------------
;; Data loading

(defn load-edn! [path]
  (-> (js/fetch path #js {:cache "no-cache"})
      (.then (fn [response]
               (if (.-ok response)
                 (.text response)
                 (throw (js/Error. (str "HTTP " (.-status response) " for " path))))))
      (.then (fn [text] (reader/read-string text)))))

(defn daily-game-for [date]
  (logic/daily-game-for @games @daily-schedule date))

(defn active-games []
  (let [active (vec (remove :archived @games))]
    (if (seq active) active @games)))

(def chosen-game (atom nil))
(def analytics-round (atom nil))

(defn analytics-mode []
  (cond
    @archive-date "archive"
    @custom-game? "challenge"
    (= @mode :free) "free"
    :else "daily"))

(defn analytics-puzzle-date []
  (cond
    @archive-date @archive-date
    (and (= @mode :daily) (not @custom-game?) (nil? @archive-date)) @daily-date
    :else nil))

(defn analytics-context []
  (let [round @analytics-round]
    {:round_id (:round-id round)
     :mode (or (:mode round) (analytics-mode))
     :puzzle_date (if round (:puzzle-date round) (analytics-puzzle-date))}))

(defn begin-analytics-round!
  ([]
   (begin-analytics-round! {}))
  ([{:keys [resumed? existing-round-id existing-started-at ended? hint-count]}]
   (let [now (analytics/now-ms)
         mode (analytics-mode)
         puzzle-date (analytics-puzzle-date)
         round-id (or existing-round-id (analytics/new-id))
         started-at (or existing-started-at now)
         round {:round-id round-id
                :started-at started-at
                :last-activity-at now
                :mode mode
                :puzzle-date puzzle-date
                :ended? (boolean ended?)}]
     (reset! analytics-round round)
     (when-not ended?
       (analytics/track! :round_start
                         {:round_id round-id
                          :mode mode
                          :puzzle_date puzzle-date
                          :resumed (boolean resumed?)}))
     round)))

(defn finish-analytics-round! [outcome]
  (when-let [{:keys [round-id started-at mode puzzle-date ended?]} @analytics-round]
    (when-not ended?
      (let [now (analytics/now-ms)]
        (swap! analytics-round assoc :ended? true :last-activity-at now)
        (analytics/track! :round_end
                          {:round_id round-id
                           :mode mode
                           :puzzle_date puzzle-date
                           :outcome outcome
                           :guesses (count @guesses)
                           :hints (if @hint 1 0)
                           :duration_ms (max 0 (- now started-at))
                           :answer_game_id (:id @chosen-game)})
        (analytics/flush! false)))))

(defn track-guess! [guess correct?]
  (when-let [{:keys [round-id last-activity-at mode puzzle-date]} @analytics-round]
    (let [now (analytics/now-ms)]
      (analytics/track! :guess_submitted
                        {:round_id round-id
                         :mode mode
                         :puzzle_date puzzle-date
                         :guess_number (count @guesses)
                         :guess_game_id (:id guess)
                         :is_correct correct?
                         :elapsed_ms (max 0 (- now (or last-activity-at now)))})
      (swap! analytics-round assoc :last-activity-at now))))

(defn reset-game! [game]
  (reset! chosen-game game)
  (reset! guesses [])
  (reset! endgame-state nil)
  (reset! modal-open? false)
  (reset! stats-open? false)
  (reset! gave-up? false)
  (reset! hint nil)
  (reset! guess-error nil)
  (reset! share-status nil)
  (reset! image-open? false)
  (reset! result-image-url nil)
  (reset! expanded-themes #{})
  (begin-analytics-round!))

;; ---------------------------------------------------------------------------
;; Daily state

(defn read-daily-state []
  (try
    (when-let [raw (safe-get-item daily-storage-key)]
      (let [data (reader/read-string raw)]
        (when (= (:date data) @daily-date) data)))
    (catch :default _ nil)))

(defn write-daily-state! []
  (when (and (= @mode :daily) @chosen-game (nil? @archive-date))
    (safe-set-item! daily-storage-key
                    (pr-str {:date @daily-date
                             :game-id (:id @chosen-game)
                             :guesses (mapv :id @guesses)
                             :state @endgame-state
                             :hint @hint
                             :gave-up? @gave-up?
                             :updated-at (now-iso)
                             :round-id (:round-id @analytics-round)
                             :round-started-at (:started-at @analytics-round)}))
    (schedule-sync!)))

(defn clear-daily-state! []
  (safe-remove-item! daily-storage-key))

(defn restore-daily! []
  (if-let [{:keys [state game-id] stored-hint :hint stored-gave-up :gave-up?
            stored-guesses :guesses stored-round-id :round-id
            stored-round-started :round-started-at}
           (read-daily-state)]
    (do
      (reset! chosen-game
              (or (first (filter #(= (:id %) game-id) @games))
                  (daily-game-for @daily-date)))
      (reset! guesses
              (->> stored-guesses
                   (keep (fn [id]
                           (when-let [game (first (filter #(= (:id %) id) @games))]
                             (assoc game ::guess-key (random-uuid)))))
                   vec))
      (reset! endgame-state state)
      (reset! hint stored-hint)
      (reset! gave-up? (boolean stored-gave-up))
      (reset! modal-open? false)
      (begin-analytics-round! {:resumed? (nil? state)
                               :existing-round-id stored-round-id
                               :existing-started-at stored-round-started
                               :ended? (some? state)
                               :hint-count (if stored-hint 1 0)})
      (when state
        (record-daily-result! state (count @guesses))))
    (do
      (clear-daily-state!)
      (reset-game! (daily-game-for @daily-date)))))

(defn carried-over-daily? []
  (logic/carried-over-daily? {:puzzle-date @daily-date
                              :today @today-date
                              :mode @mode
                              :custom? @custom-game?
                              :archive-date @archive-date}))

(defn refresh-daily! []
  (when (= @data-state :ready)
    (let [today (logic/brt-date)]
      (reset! today-date today)
      (when (and (not= today @daily-date)
                 (not (logic/keep-started-daily?
                       {:puzzle-date @daily-date
                        :today today
                        :mode @mode
                        :custom? @custom-game?
                        :archive-date @archive-date
                        :guesses @guesses
                        :endgame @endgame-state
                        :hint @hint
                        :gave-up? @gave-up?})))
        (reset! daily-date today)
        (when (and (= @mode :daily) (not @custom-game?) (nil? @archive-date))
          (restore-daily!))
        (when @auth-user
          (sync-now!))))))

;; ---------------------------------------------------------------------------
;; Theme

(defn stored-theme []
  (let [value (safe-get-item "boardle-theme")]
    (when (contains? #{"light" "dark" "system"} value)
      (keyword value))))

(defn system-dark? []
  (try (.-matches (js/matchMedia "(prefers-color-scheme: dark)"))
       (catch :default _ false)))

(def theme-preference (atom (or (stored-theme) :system)))
(def theme (atom (if (= @theme-preference :system)
                   (if (system-dark?) "dark" "light")
                   (name @theme-preference))))
(def theme-menu-open? (atom false))
(def theme-popover-side (atom :left))

(defn apply-theme! []
  (let [next-theme (if (= @theme-preference :system)
                     (if (system-dark?) "dark" "light")
                     (name @theme-preference))]
    (reset! theme next-theme)
    (.setAttribute js/document.documentElement "data-theme" next-theme)
    (doseq [meta (array-seq (.querySelectorAll js/document "meta[name=theme-color]"))]
      (.setAttribute meta "content" (if (= next-theme "dark") "#0b1020" "#f4f7fb")))))

(defn set-theme-preference! [preference]
  (reset! theme-preference preference)
  (safe-set-item! "boardle-theme" (name preference))
  (apply-theme!)
  (touch-preferences!))

(defonce system-theme-listener
  (try
    (.addEventListener (js/matchMedia "(prefers-color-scheme: dark)") "change"
      (fn [_] (when (= @theme-preference :system) (apply-theme!))))
    true
    (catch :default _ false)))

;; ---------------------------------------------------------------------------
;; URL / custom games

(defn url-param [key]
  (try
    (.get (js/URLSearchParams. (.-search js/window.location)) key)
    (catch :default _ nil)))

(defn custom-game-from-url []
  (when (seq @games)
    (or (when-let [token (url-param "c")]
          (logic/game-for-challenge-token @games token))
        (when-let [seed (url-param "seed")]
          (nth @games (mod (logic/date-hash (str "seed:" seed)) (count @games)))))))

(defn challenge-url [game]
  (let [url (js/URL. (.-href js/window.location))]
    (set! (.-search url) (str "?c=" (logic/challenge-token game)))
    (.toString url)))

;; ---------------------------------------------------------------------------
;; Archive

(defn archive-date-from-url []
  (when-let [date (url-param "d")]
    (when (and (re-matches #"\d{4}-\d{2}-\d{2}" date)
               (contains? @daily-schedule date)
               (neg? (compare date (logic/brt-date))))
      date)))

(defn sync-url! []
  (try
    (let [url (js/URL. (.-href js/window.location))]
      (cond
        @archive-date (set! (.-search url) (str "?d=" @archive-date))
        @custom-game? nil
        :else (set! (.-search url) ""))
      (.replaceState js/history nil "" (.toString url)))
    (catch :default _ nil)))

(defn start-archive! [date]
  (reset! archive-date date)
  (reset! custom-game? false)
  (reset! mode :daily)
  (reset-game! (daily-game-for date)))

(defn play-again! []
  (let [pool (active-games)
        others (vec (remove #(= (:id %) (:id @chosen-game)) pool))
        next-game (rand-nth (if (seq others) others pool))]
    (reset! custom-game? false)
    (reset! archive-date nil)
    (sync-url!)
    (reset-game! next-game)))

(defn open-archive! [date]
  (start-archive! date)
  (reset! archive-open? false)
  (safe-set-item! "boardle-mode" "daily")
  (sync-url!)
  (touch-preferences!))

(defn back-to-today! []
  (reset! archive-date nil)
  (reset! archive-open? false)
  (reset! mode :daily)
  (reset! daily-date (logic/brt-date))
  (safe-set-item! "boardle-mode" "daily")
  (sync-url!)
  (restore-daily!)
  (touch-preferences!))

(defn play-today! []
  (reset! daily-date (logic/brt-date))
  (restore-daily!))

;; ---------------------------------------------------------------------------
;; Game flow

(defn initialize-game! []
  (if-let [custom (custom-game-from-url)]
    (do
      (reset! mode :free)
      (reset! custom-game? true)
      (reset-game! custom))
    (if-let [archive (archive-date-from-url)]
      (start-archive! archive)
      (do
        (reset! archive-date nil)
        (reset! custom-game? false)
        (if (= @mode :daily)
          (restore-daily!)
          (reset-game! (rand-nth (active-games))))))))

(defn load-data! []
  (reset! data-state :loading)
  (reset! load-error nil)
  (-> (js/Promise.all
       #js [(load-edn! "/data/games.edn")
            (load-edn! "/data/daily.edn")])
      (.then (fn [results]
               (reset! games (aget results 0))
               (reset! daily-schedule (or (aget results 1) {}))
               (reset! daily-date (logic/brt-date))
               (reset! today-date @daily-date)
               (reset! data-state :ready)
               (initialize-game!)
               (when @auth-user
                 (sync-now!))))
      (.catch (fn [error]
                (reset! load-error (or (.-message error) (str error)))
                (reset! data-state :error)))))

(defn set-mode! [new-mode]
  (when (and (= @data-state :ready)
             (or (not= new-mode @mode) @custom-game? @archive-date))
    (reset! mode new-mode)
    (reset! custom-game? false)
    (reset! archive-date nil)
    (safe-set-item! "boardle-mode" (name new-mode))
    (sync-url!)
    (touch-preferences!)
    (refresh-daily!)
    (if (= new-mode :daily)
      (restore-daily!)
      (reset-game! (rand-nth (active-games))))))

;; ---------------------------------------------------------------------------
;; Mobile viewport

(defn mobile-layout? []
  (or (<= (.-innerWidth js/window) 560)
      (boolean (.-matches (js/matchMedia "(pointer: coarse)")))))

(defn blur-active-element! []
  (when (mobile-layout?)
    (when-let [element (.-activeElement js/document)]
      (when (some? (.-blur element))
        (.blur element)))))

(defn scroll-to-latest-feedback! []
  (when (mobile-layout?)
    (js/setTimeout
     (fn []
       (when-let [element (or (js/document.querySelector ".answer-card")
                              (js/document.querySelector ".guess"))]
         (let [panel (js/document.querySelector ".search-panel")
               panel-bottom (if panel
                              (.-bottom (.getBoundingClientRect panel))
                              0)
               element-top (.-top (.getBoundingClientRect element))
               delta (- element-top panel-bottom 12)]
           (when (> (js/Math.abs delta) 1)
             (js/window.scrollBy 0 delta)))))
     180)))

(def viewport-baseline (atom nil))

(defn input-focused? []
  (let [active (.-activeElement js/document)]
    (boolean
     (and active
          (or (= (.-tagName active) "INPUT")
              (= (.-tagName active) "TEXTAREA")
              (.-isContentEditable active))))))

(defn update-viewport! []
  (let [root (.-documentElement js/document)
        viewport (.-visualViewport js/window)
        height (if viewport (.-height viewport) (.-innerHeight js/window))
        visual-inset (if viewport
                       (max 0 (- (.-innerHeight js/window) (.-height viewport)))
                       0)
        focused? (input-focused?)
        baseline (or @viewport-baseline (.-innerHeight js/window))
        resized-inset (if focused?
                        (max 0 (- baseline (.-innerHeight js/window)))
                        0)
        keyboard-open? (and (mobile-layout?)
                            (> (max visual-inset resized-inset) 120))]
    (when-not focused?
      (reset! viewport-baseline (.-innerHeight js/window)))
    (.setProperty (.-style root) "--vvh" (str height "px"))
    (if keyboard-open?
      (.add (.-classList root) "keyboard-open")
      (.remove (.-classList root) "keyboard-open"))))

(defonce viewport-listeners
  (do
    (.addEventListener js/window "resize" update-viewport!)
    (.addEventListener js/window "orientationchange"
                       (fn []
                         (reset! viewport-baseline nil)
                         (update-viewport!)))
    (when-let [viewport (.-visualViewport js/window)]
      (.addEventListener viewport "resize" update-viewport!)
      (.addEventListener viewport "scroll" update-viewport!))
    (update-viewport!)))

(defn search-panel-into-view! []
  (when (mobile-layout?)
    (js/setTimeout
     (fn []
       (when-let [element (js/document.querySelector ".search-panel")]
         (.scrollIntoView element #js {:block "start"})))
     80)))

(defn check-guess [guess-id]
  (when (and guess-id @chosen-game (not @endgame-state))
    (if-let [guess (first (filter (fn [game] (= (:id game) guess-id)) @games))]
      (if (logic/duplicate-guess? @guesses guess)
        (reset! guess-error "You already guessed that game.")
        (do
          (reset! guess-error nil)
          (blur-active-element!)
          (swap! guesses conj (assoc guess ::guess-key (random-uuid)))
          (let [correct? (= guess @chosen-game)]
            (track-guess! guess correct?)
            (if correct?
              (do
                (reset! endgame-state :won)
                (reset! modal-open? true)
                (record-daily-result! :won (count @guesses))
                (finish-analytics-round! "won"))
              (when (>= (count @guesses) max-guesses)
                (reset! endgame-state :lost)
                (reset! modal-open? true)
                (record-daily-result! :lost (count @guesses))
                (finish-analytics-round! "lost"))))
          (scroll-to-latest-feedback!)
          (write-daily-state!)))
      (reset! guess-error "That game is not in the list."))))

(defn give-up! []
  (when (and (not @endgame-state)
             (js/confirm "Give up and reveal the answer?"))
    (reset! gave-up? true)
    (reset! endgame-state :lost)
    (reset! modal-open? true)
    (record-daily-result! :lost (count @guesses))
    (finish-analytics-round! "gave_up")
    (write-daily-state!)))

(defn use-hint! []
  (when (and (not @endgame-state) (>= (count @guesses) 3) (nil? @hint))
    (if-let [next-hint (logic/pick-hint @chosen-game @guesses)]
      (do
        (reset! hint next-hint)
        (reset! guess-error nil)
        (write-daily-state!))
      (reset! guess-error "No hints are available for this game."))))

;; ---------------------------------------------------------------------------
;; Sharing

(declare format-date)

(defn fallback-copy! [text on-success on-failure]
  (try
    (let [element (.createElement js/document "textarea")]
      (set! (.-value element) text)
      (set! (.-position (.-style element)) "fixed")
      (set! (.-opacity (.-style element)) "0")
      (.appendChild (.-body js/document) element)
      (.select element)
      (let [ok (.execCommand js/document "copy")]
        (.removeChild (.-body js/document) element)
        (if ok (on-success) (on-failure))))
    (catch :default _
      (on-failure))))

(defn track-share! [action-type success?]
  (analytics/track! :share_action
                    (merge (analytics-context)
                           {:action_type action-type
                            :success success?})))

(defn copy-text!
  ([text] (copy-text! text "copy_result"))
  ([text action-type]
   (let [on-success (fn []
                      (track-share! action-type true)
                      (reset! share-status "Copied!")
                      (js/setTimeout #(reset! share-status nil) 2000))
         on-failure (fn []
                      (track-share! action-type false)
                      (reset! share-status "Copy failed")
                      (js/setTimeout #(reset! share-status nil) 2000))]
     (if-let [clipboard (.-clipboard js/navigator)]
       (-> (.writeText clipboard text)
           (.then (fn [_] (on-success)))
           (.catch (fn [_] (fallback-copy! text on-success on-failure))))
       (fallback-copy! text on-success on-failure)))))

(defn share-play-url []
  (cond
    @archive-date (str logic/site-url "?d=" @archive-date)
    (= @mode :daily) logic/site-url
    :else (str logic/site-url "?c=" (logic/challenge-token @chosen-game))))

(defn windows-platform? []
  (logic/windows-platform?
   (or (some-> (.-userAgentData js/navigator) .-platform)
       (.-platform js/navigator))
   (.-userAgent js/navigator)))

(defn share-result! []
  (let [text (logic/share-text {:date (or @archive-date @daily-date)
                                :mode @mode
                                :guesses @guesses
                                :game @chosen-game
                                :result @endgame-state
                                :hint-used? (boolean @hint)
                                :gave-up? @gave-up?
                                :url (share-play-url)})]
    (if (and (.-share js/navigator) (not (windows-platform?)))
      (try
        (-> (.share js/navigator #js {:title "Boardle" :text text})
            (.then (fn [_] (track-share! "share_native" true)))
            (.catch (fn [_]
                      (track-share! "share_native" false)
                      (copy-text! text "copy_result"))))
        (catch :default _
          (track-share! "share_native" false)
          (copy-text! text "copy_result")))
      (copy-text! text "copy_result"))))

;; ---------------------------------------------------------------------------
;; Shareable result image

(defn image-date-label []
  (cond
    @archive-date (str "Archive · " (format-date @archive-date))
    (= @mode :daily) (str "Daily · " (format-date @daily-date))
    :else "Free play"))

(def image-column-labels
  {:rank "Rank"
   :minplayers "Min"
   :maxplayers "Max"
   :playingtime "Time"
   :weight "Weight"
   :yearpublished "Year"})

(defn result-image-rows []
  (for [guess @guesses]
    (for [attribute logic/attribute-order]
      (let [label (get logic/guess-attrs attribute)
            value (get guess attribute)
            {:keys [arrow]} (logic/attribute-feedback label value (get @chosen-game attribute))]
        {:attribute attribute
         :arrow arrow}))))

(defn result-outcome []
  (case @endgame-state
    :won (str "Solved in " (count @guesses) "/" max-guesses
              (when @hint " (with a hint)"))
    :lost (if @gave-up? "Gave up" (str "X/" max-guesses))
    ""))

(def ^:private canvas-font-fallback
  "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif")

(defn canvas-font
  ([weight size] (canvas-font weight size "Plus Jakarta Sans"))
  ([weight size family]
   (str weight " " size "px " family ", " canvas-font-fallback)))

(defn canvas-round-rect! [ctx x y w h r]
  (.beginPath ctx)
  (if (.-roundRect ctx)
    (.roundRect ctx x y w h r)
    (do
      (.moveTo ctx (+ x r) y)
      (.arcTo ctx (+ x w) y (+ x w) (+ y h) r)
      (.arcTo ctx (+ x w) (+ y h) x (+ y h) r)
      (.arcTo ctx x (+ y h) x y r)
      (.arcTo ctx x y (+ x w) y r)
      (.closePath ctx))))

(defn fit-font-size [ctx text max-width weight start-size]
  (loop [size start-size]
    (set! (.-font ctx) (canvas-font weight size))
    (if (or (<= size 18)
            (<= (.-width (.measureText ctx text)) max-width))
      size
      (recur (- size 2)))))

(defn render-result-canvas []
  (let [canvas (.createElement js/document "canvas")
        size 1080
        ctx (.getContext canvas "2d")
        rows (vec (result-image-rows))
        row-count (max 1 (count rows))
        column-count (count logic/attribute-order)
        cell 88
        gap 16
        grid-width (+ (* column-count cell) (* (dec column-count) gap))
        grid-height (+ (* row-count cell) (* (dec row-count) gap))
        start-x (/ (- size grid-width) 2)
        start-y (+ 240 (max 0 (quot (- 500 grid-height) 2)))]
    (set! (.-width canvas) size)
    (set! (.-height canvas) size)
    (set! (.-fillStyle ctx) "#0b1020")
    (.fillRect ctx 0 0 size size)
    (set! (.-fillStyle ctx) "#2563eb")
    (.fillRect ctx 0 0 size 10)
    (set! (.-textAlign ctx) "center")
    (set! (.-textBaseline ctx) "alphabetic")
    (set! (.-fillStyle ctx) "#f8fafc")
    (set! (.-font ctx) (canvas-font "800" 64 "Outfit"))
    (.fillText ctx "Boardle" (/ size 2) 120)
    (set! (.-fillStyle ctx) "#93a1ba")
    (set! (.-font ctx) (canvas-font "400" 30))
    (.fillText ctx (image-date-label) (/ size 2) 168)
    (doseq [[col-index attribute] (map-indexed vector logic/attribute-order)]
      (let [x (+ start-x (* col-index (+ cell gap)))]
        (set! (.-fillStyle ctx) "#7f8ca3")
        (set! (.-font ctx) (canvas-font "600" 18))
        (set! (.-textAlign ctx) "center")
        (set! (.-textBaseline ctx) "alphabetic")
        (.fillText ctx (get image-column-labels attribute)
                   (+ x (/ cell 2)) (- start-y 20))))
    (doseq [[row-index row] (map-indexed vector rows)
            [col-index {:keys [arrow]}] (map-indexed vector row)]
      (let [x (+ start-x (* col-index (+ cell gap)))
            y (+ start-y (* row-index (+ cell gap)))
            match? (= arrow "✅")
            indicator (cond
                        match? "✓"
                        (= arrow "⬆️") "▲"
                        :else "▼")]
        (set! (.-fillStyle ctx) (if match? "#2563eb" "#172136"))
        (canvas-round-rect! ctx x y cell cell 16)
        (.fill ctx)
        (when-not match?
          (set! (.-strokeStyle ctx) "#2b3852")
          (set! (.-lineWidth ctx) 3)
          (canvas-round-rect! ctx x y cell cell 16)
          (.stroke ctx))
        (set! (.-textAlign ctx) "center")
        (set! (.-textBaseline ctx) "middle")
        (set! (.-fillStyle ctx) (if match? "#ffffff" "#93a1ba"))
        (set! (.-font ctx) (canvas-font "700" 34))
        (.fillText ctx indicator (+ x (/ cell 2)) (+ y (/ cell 2) 2))))
    (set! (.-textBaseline ctx) "alphabetic")
    (set! (.-textAlign ctx) "center")
    (set! (.-fillStyle ctx) "#eaf1ff")
    (set! (.-font ctx) (canvas-font "700" 44))
    (.fillText ctx (result-outcome) (/ size 2) (+ start-y grid-height 84))
    (set! (.-fillStyle ctx) "#93a1ba")
    (set! (.-font ctx) (canvas-font "600" 28))
    (.fillText ctx "Can you beat it?" (/ size 2) 900)
    (let [display-url (str/replace (share-play-url) #"^https?://" "")
          label (str "Play at " display-url)
          font-size (fit-font-size ctx label 860 "700" 28)]
      (set! (.-font ctx) (canvas-font "700" font-size))
      (let [text-width (.-width (.measureText ctx label))
            button-width (min 960 (+ text-width 72))
            button-height 74
            button-x (/ (- size button-width) 2)
            button-y 930]
        (set! (.-fillStyle ctx) "#2563eb")
        (canvas-round-rect! ctx button-x button-y button-width button-height 37)
        (.fill ctx)
        (set! (.-fillStyle ctx) "#ffffff")
        (set! (.-textBaseline ctx) "middle")
        (set! (.-textAlign ctx) "center")
        (.fillText ctx label (/ size 2) (+ button-y (/ button-height 2) 2))))
    (set! (.-textBaseline ctx) "alphabetic")
    (set! (.-fillStyle ctx) "#5c6a82")
    (set! (.-font ctx) (canvas-font "500" 22))
    (.fillText ctx "BGG Top 100 · One puzzle a day" (/ size 2) 1046)
    canvas))

(defn result-image-filename []
  (str "boardle-" (or @archive-date @daily-date) ".png"))

(defn open-result-image! []
  (reset! result-image-url (.toDataURL (render-result-canvas) "image/png"))
  (reset! share-status nil)
  (reset! image-open? true)
  (track-share! "open_image" true))

(defn save-result-image! []
  (when @result-image-url
    (let [link (.createElement js/document "a")]
      (set! (.-href link) @result-image-url)
      (set! (.-download link) (result-image-filename))
      (.appendChild (.-body js/document) link)
      (.click link)
      (.remove link)
      (track-share! "save_image" true)
      (reset! share-status "Image saved!")
      (js/setTimeout #(reset! share-status nil) 2500))))

;; ---------------------------------------------------------------------------
;; Formatting and small components

(defn format-date [iso]
  (try
    (let [formatter (js/Intl.DateTimeFormat.
                     "en-US"
                     #js {:timeZone "UTC"
                          :month "long"
                          :day "numeric"
                          :year "numeric"})]
      (.format formatter (js/Date. (str iso "T12:00:00Z"))))
    (catch :default _ iso)))

(def countdown-seconds (atom (logic/seconds-until-brt-midnight)))

(defonce countdown-timer
  (js/setInterval
   (fn []
     (refresh-daily!)
     (reset! countdown-seconds (logic/seconds-until-brt-midnight)))
   1000))

(defonce date-focus-listener
  (.addEventListener js/window "focus" (fn [] (refresh-daily!))))

(defonce date-visibility-listener
  (.addEventListener js/document "visibilitychange"
    (fn []
      (when (= "visible" (.-visibilityState js/document))
        (refresh-daily!)))))

(defn countdown-value []
  [:span {:class "countdown"} (logic/format-countdown @countdown-seconds)])

(defn countdown-label []
  [:span {:class "countdown"} "New puzzle in " (logic/format-countdown @countdown-seconds)])

(defn credits []
  [:p {:class "credits"} "made with ❤️ by "
   [:a {:href "https://github.com/strobelt"} "strobelt"]])

(defn bg-option-format [bg]
  {:value (:id bg)
   :label (str (:name bg) " (" (:yearpublished bg) ")"
               (when (:archived bg) " · archived"))})

(defn select-bg-options []
  (->> @games
       (map bg-option-format)
       (sort-by :label)))

(defn game-image [game]
  (or (:thumbnail game) (:image game)))

(defn game-full-image [game]
  (or (:image game) (:thumbnail game)))

;; ---------------------------------------------------------------------------
;; Feedback

(defn feedback-icon [arrow]
  (let [match? (= arrow "✅")
        up? (= arrow "⬆️")
        path (cond
               match? "M2.4 6.2 4.9 9 9.6 3"
               up? "M6 9V3M3.2 5.8 6 3l2.8 2.8"
               :else "M6 3v6M3.2 6.2 6 9l2.8-2.8")]
    [:span {:class (str "attr-icon" (when match? " attr-icon--match"))
            :aria-hidden "true"}
     [:svg {:viewBox "0 0 12 12" :width "12" :height "12"
            :fill "none" :stroke "currentColor"
            :stroke-width "2.1" :stroke-linecap "round"
            :stroke-linejoin "round"}
      [:path {:d path}]]]))

(defn attribute-card [attribute value baseline]
  (let [{:keys [arrow label title]} (logic/attribute-feedback attribute value baseline)
        match? (= arrow "✅")
        display (logic/display-value attribute value)]
    [:div {:key attribute
           :class (str "guess-attr" (when match? " attr-match"))
           :title title
           :aria-label (str attribute ": " display ". " title)}
     [:div {:class "attr-label"} attribute]
     [:div {:class "attr-value"} display]
     [:div {:class "attr-hint"}
      [feedback-icon arrow]
      (when label [:span label])]]))

(defn bgg-url [game]
  (str "https://boardgamegeek.com/boardgame/" (:id game)))

(defn bgg-link [game label]
  [:a {:class "bgg-link"
       :href (bgg-url game)
       :target "_blank"
       :rel "noopener noreferrer"
       :title (str "View " (:name game) " on BoardGameGeek")}
   label])

(defn matched-attributes []
  (->> logic/attribute-order
       (mapcat (fn [attribute]
                 (let [label (get logic/guess-attrs attribute)]
                   (for [g @guesses
                         :let [feedback (logic/attribute-feedback
                                         label
                                         (get g attribute)
                                         (get @chosen-game attribute))]
                         :when (= "✅" (:arrow feedback))]
                     [label (logic/display-value label (get g attribute))]))))
       (distinct)))

(defn matched-themes []
  (let [hidden (set (:themes @chosen-game))]
    (->> @guesses
         (mapcat :themes)
         (filter hidden)
         (distinct))))

(defn toggle-theme-expansion! [game-id]
  (swap! expanded-themes
         (fn [expanded]
           (if (contains? expanded game-id)
             (disj expanded game-id)
             (conj expanded game-id)))))

(defn theme-chip-list [game baseline container-class chip-class]
  (let [themes (logic/ordered-themes (:themes game) (:themes baseline))
        matches (set (:themes baseline))
        expanded? (contains? @expanded-themes (:id game))
        overflow? (> (count themes) logic/theme-chip-limit)
        shown (if expanded? themes (take logic/theme-chip-limit themes))]
    (when (seq themes)
      [:div {:class container-class}
       (for [theme shown]
         [:span {:key theme
                 :class (str chip-class
                             (when (contains? matches theme) " theme-match"))}
          theme])
       (when overflow?
         [:button {:type "button"
                   :class (str chip-class " theme-more")
                   :aria-expanded (if expanded? "true" "false")
                   :aria-label (if expanded?
                                 (str "Show fewer themes for " (:name game))
                                 (str "Show " (- (count themes) logic/theme-chip-limit)
                                      " more themes for " (:name game)))
                   :title (if expanded?
                            "Show fewer themes"
                            (str "Show " (- (count themes) logic/theme-chip-limit)
                                 " more themes"))
                   :on-click #(toggle-theme-expansion! (:id game))}
          (if expanded?
            "Show less"
            (str "+" (- (count themes) logic/theme-chip-limit) " more"))])])))

(defn themes-row [game baseline]
  (theme-chip-list game baseline "themes" "theme-chip"))

(defn render-guess [g]
  [:article {:key (str (::guess-key g)) :class "guess"}
   [:div {:class "guess-head"}
    [:img {:src (game-image g) :class "guess-cover" :alt (:name g)
           :loading "lazy" :decoding "async" :width "56" :height "56"}]
    [:div
     [:div {:class "guess-name"} (:name g)]
     [:div {:class "guess-sub"}
      (str "#" (:rank g) " · " (:yearpublished g) " · ")
      [bgg-link g "BGG ↗"]]]]
   [:div {:class "attr-container"}
    (map (fn [a] (attribute-card (a logic/guess-attrs) (a g) (a @chosen-game)))
         logic/attribute-order)]
   (themes-row g @chosen-game)])

(defn visible-guesses []
  (let [answered-id (when (= @endgame-state :won)
                      (:id @chosen-game))]
    (->> @guesses
         (remove #(and answered-id (= (:id %) answered-id)))
         reverse)))

(defn answer-facts []
  [:div {:class "answer-facts"}
   [:div {:class "attr-container"}
    (map (fn [a] (attribute-card (a logic/guess-attrs) (a @chosen-game) (a @chosen-game)))
         logic/attribute-order)]
   (themes-row @chosen-game nil)])

;; ---------------------------------------------------------------------------
;; Rich reveal

(defn format-number [value]
  (when (seq value)
    (let [number (js/parseFloat value)]
      (when-not (js/isNaN number)
        (.toFixed number 2)))))

(defn related-games [game limit]
  (let [hidden (set (:themes game))]
    (->> @games
         (remove #(= (:id %) (:id game)))
         (map (fn [other] [other (count (filter hidden (:themes other)))]))
         (filter #(pos? (second %)))
         (sort-by second >)
         (take limit)
         (map first))))

(defn rich-reveal [game]
  (let [related (seq (related-games game 3))
        weight (logic/format-weight (:weight game))
        rating (format-number (:rating game))]
    [:section {:class "rich-reveal"}
     (when (seq (:description game))
       [:details {:class "game-description"}
        [:summary "About this game"]
        [:p (:description game)]])
     (when (seq (:designers game))
       [:p {:class "game-credit"}
        [:span {:class "game-credit-label"} "Designer"]
        (str/join ", " (:designers game))])
     (theme-chip-list game nil "category-chips" "category-chip")
     (when (or weight rating)
       [:p {:class "game-meta"}
        (when weight (str "Weight " weight " / 5"))
        (when (and weight rating) " · ")
        (when rating (str "Rating " rating " / 10"))])
     (when related
       [:div {:class "related-games"}
        [:h3 {:class "related-heading"} "Games with similar themes"]
        [:ul {:class "related-list"}
         (for [other related]
           [:li {:key (:id other)}
            [bgg-link other (:name other)]])]])]))

;; ---------------------------------------------------------------------------
;; Endgame and stats

(defn result-actions []
  [:div {:class "result-actions"}
   [:button {:type "button" :class "primary-button" :on-click share-result!}
    "Copy result"]
   [:button {:type "button" :class "ghost-button" :on-click open-result-image!}
    "Share image"]
   [:button {:type "button" :class "ghost-button"
             :on-click #(copy-text! (challenge-url @chosen-game) "copy_challenge")}
    "Copy challenge link"]
   (when @share-status
     [:span {:class "share-status" :role "status"} @share-status])])

(defn stats-grid []
  (let [played (:played @stats)
        wins (:wins @stats)
        win-rate (if (zero? played) 0 (js/Math.round (* 100 (/ wins played))))]
    [:div {:class "stats-grid"}
     [:div {:class "stat"}
      [:span {:class "stat-value"} played]
      [:span {:class "stat-label"} "Played"]]
     [:div {:class "stat"}
      [:span {:class "stat-value"} (str win-rate "%")]
      [:span {:class "stat-label"} "Win rate"]]
     [:div {:class "stat"}
      [:span {:class "stat-value"} (:streak @stats)]
      [:span {:class "stat-label"} "Current streak"]]
     [:div {:class "stat"}
      [:span {:class "stat-value"} (:max-streak @stats)]
      [:span {:class "stat-label"} "Best streak"]]]))

(defn distribution []
  (let [values (:distribution @stats)
        maximum (apply max 1 values)]
    [:div {:class "distribution"}
     (for [guess-count (range 1 (inc max-guesses))]
       (let [count (get values (dec guess-count) 0)
             width (if (zero? maximum) 0 (* 100 (/ count maximum)))]
         [:div {:key guess-count :class "distribution-row"}
          [:span {:class "distribution-label"} guess-count]
          [:div {:class "distribution-track"}
           [:div {:class "distribution-fill" :style {:width (str width "%")}}]]
          [:span {:class "distribution-count"} count]]))]))

(defn stats-content []
  [:div {:class "stats-content"}
   [:div {:class "stats-head"}
    [:h2 {:id "stats-title" :class "endgame-title"} "Your stats"]
    [:p {:class "endgame-sub"} "Daily puzzles only"]]
   [stats-grid]
   [:h3 {:class "stats-heading"} "Guess distribution"]
   [distribution]
   [:p {:class "stats-countdown"}
    (if (carried-over-daily?)
      "A new daily puzzle is ready."
      [countdown-label])]
   (if @auth-user
     [:p {:class "stats-note"} "Stats are synced to your account."]
     [:button {:type "button" :class "link-button"
               :on-click (fn []
                           (when (js/confirm "Reset your stats? This cannot be undone.")
                             (reset! stats logic/default-stats)
                             (write-stats!)))}
      "Reset stats"])])

(defn stats-modal []
  (when @stats-open?
    [:div {:class "overlay" :on-click #(reset! stats-open? false)}
     [:div {:class "stats-container"
            :role "dialog"
            :aria-modal "true"
            :aria-labelledby "stats-title"
            :on-click (fn [e] (.stopPropagation e))}
      [:button {:type "button" :class "modal-close"
                :aria-label "Close stats" :title "Close"
                :autoFocus true
                :on-click #(reset! stats-open? false)} "×"]
      [stats-content]]]))

(defn archive-months []
  (->> (logic/past-dates @daily-schedule (logic/brt-date))
       (partition-by logic/month-label)
       (map (fn [dates] [(logic/month-label (first dates)) dates]))))

(defn archive-modal []
  (when @archive-open?
    [:div {:class "overlay" :on-click #(reset! archive-open? false)}
     [:div {:class "archive-container"
            :role "dialog"
            :aria-modal "true"
            :aria-labelledby "archive-title"
            :on-click (fn [e] (.stopPropagation e))}
      [:button {:type "button" :class "modal-close"
                :aria-label "Close archive" :title "Close"
                :autoFocus true
                :on-click #(reset! archive-open? false)} "×"]
      [:div {:class "archive-head"}
       [:h2 {:id "archive-title" :class "howto-title"} "Past puzzles"]
       [:p {:class "archive-note"}
        "Replay any earlier daily. Archive games do not affect your stats."]]
      (when @archive-date
        [:button {:type "button" :class "primary-button archive-today"
                  :on-click back-to-today!}
         "Back to today"])
      [:div {:class "archive-list"}
       (for [[label dates] (archive-months)]
         [:section {:key label :class "archive-month"}
          [:h3 {:class "archive-month-title"} label]
          [:div {:class "archive-grid"}
           (for [date dates]
             [:button {:key date :type "button"
                       :class (str "archive-day"
                                   (when (= date @archive-date)
                                     " archive-day--active"))
                       :title (format-date date)
                       :aria-label (str "Play " (format-date date))
                       :aria-pressed (= date @archive-date)
                       :on-click #(open-archive! date)}
              (logic/day-of-month date)])]])]]]))

(defn result-image-modal []
  (when @image-open?
    [:div {:class "overlay" :on-click #(reset! image-open? false)}
     [:div {:class "image-modal"
            :role "dialog"
            :aria-modal "true"
            :aria-labelledby "image-title"
            :on-click (fn [e] (.stopPropagation e))}
      [:button {:type "button" :class "modal-close"
                :aria-label "Close image preview" :title "Close"
                :autoFocus true
                :on-click #(reset! image-open? false)} "×"]
      [:div {:class "image-modal-content"}
       [:h2 {:id "image-title" :class "howto-title"} "Share your result"]
       [:img {:src @result-image-url :class "result-image-preview"
              :alt "Boardle result card"}]
       [:div {:class "image-actions"}
        [:button {:type "button" :class "primary-button"
                  :on-click save-result-image!}
         "Save image"]
        [:button {:type "button" :class "ghost-button"
                  :on-click #(reset! image-open? false)}
         "Close"]
        (when @share-status
          [:span {:class "share-status" :role "status"} @share-status])]]]]))

(defn render-endgame [state]
  [:div {:key (:id @chosen-game) :class "endgame"
         :role "dialog"
         :aria-modal "true"
         :aria-labelledby "endgame-title"
         :on-click (fn [e] (.stopPropagation e))}
   [:div {:class "game-container"}
    [:button {:type "button" :class "modal-close"
              :aria-label "Close result" :title "Close"
              :autoFocus true
              :on-click #(reset! modal-open? false)} "×"]
    [:div {:class "endgame-badge"} (if (= state :won) "🎉" "😅")]
    [:h2 {:id "endgame-title" :class "endgame-title"}
     (if (= state :won)
       "You got it!"
       (if @gave-up? "You gave up" "Better luck next time"))]
    [:p {:class "endgame-sub"}
     (if (= state :won)
       (str "Solved in " (count @guesses) " guesses"
            (when @hint " (with a hint)"))
       "The game was")]
    [:img {:src (game-full-image @chosen-game) :class "game-image"
           :alt (:name @chosen-game) :loading "lazy" :decoding "async"}]
    [:h3 {:class "endgame-name"} (:name @chosen-game)]
    [:p {:class "answer-meta"}
     (str "#" (:rank @chosen-game) " · " (:yearpublished @chosen-game) " · ")
     [bgg-link @chosen-game "View on BGG ↗"]]
    [answer-facts]
    [rich-reveal @chosen-game]
    [result-actions]
    [:button {:type "button" :class "ghost-button stats-link"
              :on-click (fn []
                          (reset! modal-open? false)
                          (reset! stats-open? true))}
     "View stats"]
    (cond
      @archive-date
      [:div {:class "result-actions archive-end-actions"}
       [:button {:type "button" :class "primary-button"
                 :on-click back-to-today!}
        "Back to today"]
       [:button {:type "button" :class "ghost-button"
                 :on-click (fn []
                             (reset! modal-open? false)
                             (reset! archive-open? true))}
        "Browse archive"]]
      (= @mode :free)
      [:button {:type "button" :class "primary-button"
                :on-click play-again!}
       "Play again"]
      (carried-over-daily?)
      [:div {:class "result-actions"}
       [:button {:type "button" :class "primary-button"
                 :on-click play-today!}
        "Play today's puzzle"]]
      :else
      [:p {:class "endgame-note"}
       "Next daily puzzle in " [countdown-value]])
    (credits)]])

(defn answer-card []
  (when @endgame-state
    (let [won? (= @endgame-state :won)
          game @chosen-game]
      [:section {:class (str "answer-card "
                             (if won? "answer-card--won" "answer-card--lost"))
                 :aria-live "polite"}
       [:div {:class "answer-card-hero"}
        [:div {:class "answer-card-art"}
         [:img {:src (game-full-image game) :class "answer-card-image"
                :alt (:name game) :loading "lazy" :decoding "async"}]
         [:span {:class "answer-card-badge" :aria-hidden "true"}
          (if won? "🎉" "😅")]]
        [:div {:class "answer-card-heading"}
         [:p {:class "answer-card-kicker"}
          (if won?
            (str "Solved in " (count @guesses) "/" max-guesses
                 (when @hint " · with a hint"))
            (if @gave-up? "You gave up" "Out of guesses"))]
         [:h2 {:class "answer-card-title"} (:name game)]
         [:p {:class "answer-card-meta"}
          (str "#" (:rank game) " · " (:yearpublished game) " · ")
          [bgg-link game "BGG ↗"]]]]
       [:div {:class "answer-card-body"}
        [answer-facts]]
       [rich-reveal game]
       [result-actions]
       (when (carried-over-daily?)
         [:div {:class "answer-card-replay"}
          [:button {:type "button" :class "primary-button"
                    :on-click play-today!}
           "Play today's puzzle"]])
       (when (= @mode :free)
         [:div {:class "answer-card-replay"}
          [:button {:type "button" :class "primary-button"
                    :on-click play-again!}
           "Play again"]])])))

;; ---------------------------------------------------------------------------
;; Accounts and cross-browser sync

(defn reset-turnstile! []
  (reset! turnstile-token nil)
  (swap! turnstile-reset-key inc))

(defn response-json [response]
  (-> (.text response)
      (.then (fn [text]
               (if (str/blank? text)
                 nil
                 (try
                   (js->clj (js/JSON.parse text) :keywordize-keys true)
                   (catch :default _ nil)))))))

(defn api-request!
  ([path] (api-request! path {}))
  ([path {:keys [method body]}]
   (try
     (let [options #js {:method (or method "GET")
                        :credentials "same-origin"}
           headers #js {}]
       (when body
         (aset headers "Content-Type" "application/json")
         (aset options "body" (js/JSON.stringify (clj->js body))))
       (aset options "headers" headers)
       (-> (js/fetch path options)
           (.then (fn [response]
                    (-> (response-json response)
                        (.then (fn [data]
                                 {:ok (.-ok response)
                                  :status (.-status response)
                                  :data data})))))
           (.catch (fn [_]
                     {:ok false
                      :status 0
                      :data {:error "Network error. Check your connection and try again."
                             :code "network"}}))))
     (catch :default _
       (js/Promise.resolve
        {:ok false
         :status 0
         :data {:error "Network error. Check your connection and try again."
                :code "network"}})))))

(defn turnstile-callback [token]
  (reset! turnstile-token token))

(defonce turnstile-component
  (r/create-class
   {:display-name "TurnstileWidget"
    :component-did-mount
    (fn [this]
      (let [node (d/dom-node this)
            timer (atom nil)
            site-key @turnstile-site-key]
        (aset this "__turnstileTimer" timer)
        (letfn [(try-render [remaining]
                  (if (and (exists? js/turnstile)
                           (some? (.-render js/turnstile)))
                    (try
                      (let [widget-id
                            (.render js/turnstile node
                                     #js {:sitekey site-key
                                          :theme (if (= @theme "dark") "dark" "light")
                                          :callback (fn [token] (turnstile-callback token))
                                          :expired-callback (fn [] (turnstile-callback nil))
                                          :error-callback (fn [] (turnstile-callback nil))})]
                        (aset this "__turnstileWidgetId" widget-id))
                      (catch :default _ nil))
                    (when (pos? remaining)
                      (reset! timer
                              (js/setTimeout
                               #(try-render (dec remaining)) 200)))))]
          (try-render 60))))
    :component-will-unmount
    (fn [this]
      (let [timer (aget this "__turnstileTimer")
            widget-id (aget this "__turnstileWidgetId")]
        (when timer (js/clearTimeout timer))
        (when (and widget-id
                   (exists? js/turnstile)
                   (some? (.-remove js/turnstile)))
          (try
            (.remove js/turnstile widget-id)
            (catch :default _ nil)))))
    :reagent-render
    (fn []
      [:div {:class "turnstile-wrap"}])}))

(defn turnstile-widget []
  [turnstile-component])

(defn turnstile-slot []
  (when @turnstile-site-key
    (with-meta [turnstile-widget] {:key @turnstile-reset-key})))


(defn apply-stats! [server-stats]
  (when server-stats
    (reset! stats (sync/server-stats->local server-stats))
    (write-stats!)))

(defn apply-account-preferences! [prefs prefs-at reinitialize?]
  (let [mapped (sync/server-preferences->local prefs)
        old-mode @mode
        next-theme (or (:theme mapped) :system)
        next-mode (or (:mode mapped) :daily)]
    (when next-theme
      (reset! theme-preference next-theme)
      (safe-set-item! "boardle-theme" (name next-theme))
      (apply-theme!))
    (when next-mode
      (reset! mode next-mode)
      (safe-set-item! "boardle-mode" (name next-mode)))
    (if prefs-at
      (do
        (reset! preferences-updated-at prefs-at)
        (safe-set-item! prefs-updated-storage-key prefs-at))
      (do
        (reset! preferences-updated-at nil)
        (safe-remove-item! prefs-updated-storage-key)))
    (when (and reinitialize?
               (= @data-state :ready)
               (not= old-mode @mode))
      (initialize-game!))))

(defn apply-server-preferences-if-needed! [prefs prefs-at reinitialize?]
  (when (and prefs
             (sync/server-preferences-newer? @preferences-updated-at prefs-at))
    (apply-account-preferences! prefs prefs-at reinitialize?)))

(defn write-server-daily! [server-daily]
  (if-let [mapped (sync/server-daily->local server-daily)]
    (safe-set-item! daily-storage-key (pr-str mapped))
    (clear-daily-state!)))

(defn apply-server-daily! [server-daily]
  (let [local (read-daily-state)
        mapped (sync/server-daily->local server-daily)]
    (when-not (sync/same-daily? local mapped)
      (if mapped
        (safe-set-item! daily-storage-key (pr-str mapped))
        (when (and local (= (:date local) @daily-date))
          (clear-daily-state!)))
      (when (and (= @data-state :ready)
                 (= @mode :daily)
                 (not @custom-game?)
                 (nil? @archive-date))
        (restore-daily!)))))

(defn adopt-account!
  "Used after an explicit login: the account becomes canonical and replaces
  the local anonymous snapshot. No local history is uploaded. Until this
  succeeds, background sync is paused so anonymous local state is never pushed
  into the account."
  []
  (when (and @auth-user (not @adopt-in-flight?))
    (reset! adopt-in-flight? true)
    (reset! sync-status :syncing)
    (-> (api-request! (str "/api/progress?date=" @daily-date))
        (.then
         (fn [{:keys [ok status data]}]
           (reset! adopt-in-flight? false)
           (if (and ok data)
             (do
               (reset! applying-sync? true)
               (try
                 (apply-stats! (:stats data))
                 (apply-account-preferences! (:preferences data)
                                             (:preferences_updated_at data)
                                             false)
                 (write-server-daily! (:daily data))
                 (reset! adopt-pending? false)
                 (reset! sync-dirty? false)
                 (when (= @data-state :ready)
                   (initialize-game!))
                 (reset! sync-status :synced)
                 (finally
                   (reset! applying-sync? false))))
             (do
               (reset! sync-status :pending)
               (when (= status 401)
                 (reset! auth-user nil)
                 (reset! adopt-pending? false)
                 (reset! sync-status :idle))))))
        (.catch (fn [_]
                  (reset! adopt-in-flight? false)
                  (reset! sync-status :pending))))))

(defn apply-sync-payload! [data]
  (reset! applying-sync? true)
  (try
    (apply-stats! (:stats data))
    (apply-server-preferences-if-needed! (:preferences data)
                                         (:preferences_updated_at data)
                                         true)
    (apply-server-daily! (:daily data))
    (reset! sync-status :synced)
    (finally
      (reset! applying-sync? false))))

(defn sync-now!
  "Push the local daily snapshot/preferences to the account and apply the
  canonical merged state returned by the server. Failures stay local."
  []
  (when (and @auth-user
             (not @adopt-pending?)
             (not @applying-sync?))
    (if @sync-in-flight?
      (reset! sync-dirty? true)
      (do
        (when-let [timer @sync-timer]
          (js/clearTimeout timer)
          (reset! sync-timer nil))
        (reset! sync-in-flight? true)
        (reset! sync-status :syncing)
        (let [local-daily (read-daily-state)
              prefs-at @preferences-updated-at
              body (cond-> {}
                     local-daily
                     (assoc :daily
                            (sync/local-state->server
                             (assoc local-daily :updated-at
                                    (or (:updated-at local-daily) (now-iso)))))
                     prefs-at
                     (assoc :preferences
                            (sync/local-preferences->server @theme-preference @mode)
                            :preferences_updated_at prefs-at))
              handle-response
              (fn [{:keys [ok status data]}]
                (reset! sync-in-flight? false)
                (cond
                  (and ok data)
                  (do
                    (apply-sync-payload! data)
                    (when @sync-dirty?
                      (schedule-sync!)))

                  (= status 401)
                  (do
                    (reset! auth-user nil)
                    (reset! sync-status :idle)
                    (reset! sync-dirty? false))

                  :else
                  (reset! sync-status :pending)))
              path (str "/api/progress?date=" @daily-date)]
          (reset! sync-dirty? false)
          (let [request (if (empty? body)
                          (api-request! path)
                          (api-request! path {:method "PUT" :body body}))]
            (-> request
                (.then handle-response)
                (.catch (fn [_]
                          (reset! sync-in-flight? false)
                          (reset! sync-status :pending))))))))))

(defn schedule-sync! []
  (when (and @auth-user (not @applying-sync?))
    (reset! sync-dirty? true)
    (reset! sync-status :pending)
    (when-let [timer @sync-timer]
      (js/clearTimeout timer))
    (reset! sync-timer
            (js/setTimeout
             (fn []
               (reset! sync-timer nil)
               (sync-now!))
             sync-debounce-ms))))

(defn touch-preferences! []
  (let [iso (now-iso)]
    (reset! preferences-updated-at iso)
    (safe-set-item! prefs-updated-storage-key iso)
    (schedule-sync!)))

(defonce sync-listeners
  (do
    (.addEventListener js/window "online"
      (fn []
        (when @auth-user
          (if @adopt-pending? (adopt-account!) (sync-now!)))))
    (.addEventListener js/window "offline"
      (fn [] (when @auth-user (reset! sync-status :pending))))
    (.addEventListener js/document "visibilitychange"
      (fn []
        (when (and @auth-user (= "visible" (.-visibilityState js/document)))
          (if @adopt-pending? (adopt-account!) (sync-now!)))))
    (.addEventListener js/window "focus"
      (fn []
        (when (and @auth-user
                   (or @adopt-pending? (= @sync-status :pending)))
          (if @adopt-pending? (adopt-account!) (sync-now!)))))
    (js/setInterval
     (fn []
       (when (and @auth-user
                  (or @adopt-pending? (= @sync-status :pending)))
         (if @adopt-pending? (adopt-account!) (sync-now!))))
     30000)
    true))

;; ---------------------------------------------------------------------------
;; Auth UI

(def auth-field-ids
  {:email "auth-email"
   :username "auth-username"
   :password "auth-password"
   :confirm-password "auth-confirm-password"})

(defn clear-field-error! [field]
  (when (contains? @auth-field-errors field)
    (swap! auth-field-errors dissoc field)))

(defn show-field-errors! [errors]
  (reset! auth-field-errors errors)
  (when (seq errors)
    (when-let [id (some (fn [field]
                          (when (contains? errors field)
                            (get auth-field-ids field)))
                        [:email :username :password :confirm-password])]
      (when-let [element (js/document.getElementById id)]
        (.focus element)))
    true))

(defn open-auth-view! [view]
  (reset! auth-view view)
  (reset! auth-error nil)
  (reset! auth-message nil)
  (reset! auth-field-errors {})
  (reset! auth-busy? false)
  (reset! auth-password "")
  (reset! auth-confirm-password "")
  (when (#{:login :register :forgot :reset} view)
    (reset-turnstile!))
  (reset! auth-modal-open? true))

(defn close-auth-modal! []
  (reset! auth-modal-open? false)
  (reset! auth-error nil)
  (reset! auth-message nil)
  (reset! auth-field-errors {})
  (reset! auth-busy? false)
  (reset! auth-password "")
  (reset! auth-confirm-password "")
  (reset! auth-reset-token nil)
  (reset-turnstile!))

(defn auth-input [label id type value-atom autocomplete error-key]
  (let [error (get @auth-field-errors error-key)
        error-id (str id "-error")]
    [:label {:class "auth-field" :for id}
     [:span {:class "auth-label"} label]
     [:input {:id id
              :class (str "auth-input" (when error " auth-input--invalid"))
              :type type
              :value @value-atom
              :autocomplete autocomplete
              :aria-invalid (if error "true" "false")
              :aria-describedby (when error error-id)
              :disabled @auth-busy?
              :on-change (fn [e]
                           (reset! value-atom (-> e .-target .-value))
                           (clear-field-error! error-key))}]
     (when error
       [:span {:id error-id :class "auth-field-error" :role "alert"} error])]))

(defn auth-banners []
  [:div
   (when @auth-error
     [:p {:class "auth-error" :role "alert"} @auth-error])
   (when @auth-message
     [:p {:class "auth-message" :role "status"} @auth-message])])

(defn submit-login! []
  (when-not @auth-busy?
    (reset! auth-error nil)
    (reset! auth-message nil)
    (let [errors (validation/login-errors
                  {:email @auth-email :password @auth-password})]
      (when-not (show-field-errors! errors)
        (reset! auth-busy? true)
        (let [email (str/trim @auth-email)
              password @auth-password
              token @turnstile-token
              body (cond-> {:email email :password password}
                     token (assoc :turnstile_token token))]
          (-> (api-request! "/api/auth/login" {:method "POST" :body body})
              (.then
               (fn [{:keys [ok data]}]
                 (reset! auth-busy? false)
                 (if ok
                   (do
                     (reset! auth-user (:user data))
                     (reset! auth-modal-open? false)
                     (reset! auth-field-errors {})
                     (reset! auth-password "")
                     (reset! auth-error nil)
                     (reset-turnstile!)
                     (reset! adopt-pending? true)
                     (adopt-account!))
                   (let [code (:code data)
                         error (:error data)]
                     (cond
                       (= code "email_unverified")
                       (do
                         (reset! auth-view :verify-sent)
                         (reset! auth-error nil)
                         (reset! auth-message
                                 (or error "Please verify your email before logging in."))
                         (reset-turnstile!))
                       (or (= code "turnstile_required")
                           (= code "turnstile_failed"))
                       (do
                         (reset-turnstile!)
                         (reset! auth-error
                                 (or error "Please complete the security check.")))
                       :else
                       (do
                         (reset-turnstile!)
                         (reset! auth-error (or error "Could not log in."))))))))))))))

(defn submit-register! []
  (when-not @auth-busy?
    (reset! auth-error nil)
    (reset! auth-message nil)
    (let [errors (validation/register-errors
                  {:email @auth-email
                   :username @auth-username
                   :password @auth-password
                   :confirm-password @auth-confirm-password})]
      (when-not (show-field-errors! errors)
        (reset! auth-busy? true)
        (let [body (cond-> {:email (str/trim @auth-email)
                            :username (str/trim @auth-username)
                            :password @auth-password}
                     @turnstile-token (assoc :turnstile_token @turnstile-token))]
          (-> (api-request! "/api/auth/register" {:method "POST" :body body})
              (.then
               (fn [{:keys [ok data]}]
                 (reset! auth-busy? false)
                 (reset-turnstile!)
                 (if ok
                   (do
                     (reset! auth-view :verify-sent)
                     (reset! auth-field-errors {})
                     (reset! auth-error nil)
                     (reset! auth-message
                             (or (:message data)
                                 "Check your email to verify your account."))
                     (reset! auth-username "")
                     (reset! auth-password "")
                     (reset! auth-confirm-password ""))
                   (if (= (:code data) "email_send_failed")
                     (do
                       (reset! auth-view :verify-sent)
                       (reset! auth-error nil)
                       (reset! auth-message (:error data))
                       (reset! auth-password "")
                       (reset! auth-confirm-password ""))
                     (reset! auth-error (or (:error data)
                                            "Could not create the account."))))))))))))

(defn submit-resend-verification! []
  (when-not @auth-busy?
    (reset! auth-busy? true)
    (reset! auth-error nil)
    (let [body (cond-> {:email @auth-email}
                 @turnstile-token (assoc :turnstile_token @turnstile-token))]
      (-> (api-request! "/api/auth/resend-verification"
                        {:method "POST" :body body})
          (.then
           (fn [{:keys [ok data]}]
             (reset! auth-busy? false)
             (reset-turnstile!)
             (if ok
               (do
                 (reset! auth-error nil)
                 (reset! auth-message
                         (or (:message data)
                             "If that account still needs verification, a new email is on its way.")))
               (reset! auth-error (or (:error data)
                                      "Could not send the email.")))))))))

(defn submit-forgot! []
  (when-not @auth-busy?
    (reset! auth-error nil)
    (reset! auth-message nil)
    (let [errors (validation/email-errors @auth-email)]
      (when-not (show-field-errors! errors)
        (reset! auth-busy? true)
        (let [body (cond-> {:email (str/trim @auth-email)}
                     @turnstile-token (assoc :turnstile_token @turnstile-token))]
          (-> (api-request! "/api/auth/forgot-password"
                            {:method "POST" :body body})
              (.then
               (fn [{:keys [ok data]}]
                 (reset! auth-busy? false)
                 (reset-turnstile!)
                 (if ok
                   (do
                     (reset! auth-view :reset-sent)
                     (reset! auth-error nil)
                     (reset! auth-message
                             (or (:message data)
                                 "If an account exists for that email, we sent a password reset link.")))
                   (reset! auth-error (or (:error data)
                                          "Could not send the reset email.")))))))))))

(defn submit-reset! []
  (when-not @auth-busy?
    (reset! auth-error nil)
    (reset! auth-message nil)
    (let [errors (validation/reset-errors
                  {:password @auth-password
                   :confirm-password @auth-confirm-password})]
      (when-not (show-field-errors! errors)
        (reset! auth-busy? true)
        (let [body (cond-> {:token @auth-reset-token
                            :password @auth-password}
                     @turnstile-token (assoc :turnstile_token @turnstile-token))]
          (-> (api-request! "/api/auth/reset-password"
                            {:method "POST" :body body})
              (.then
               (fn [{:keys [ok data]}]
                 (reset! auth-busy? false)
                 (reset-turnstile!)
                 (if ok
                   (do
                     (reset! auth-reset-token nil)
                     (reset! auth-field-errors {})
                     (reset! auth-password "")
                     (reset! auth-confirm-password "")
                     (reset! auth-view :login)
                     (reset! auth-error nil)
                     (reset! auth-message
                             (or (:message data)
                                 "Password updated. You can log in now.")))
                   (reset! auth-error (or (:error data)
                                          "Could not reset the password.")))))))))))

(defn logout! []
  (when-not @auth-busy?
    (reset! auth-busy? true)
    (reset! auth-error nil)
    (-> (api-request! "/api/auth/logout" {:method "POST" :body {}})
        (.then
         (fn [{:keys [ok status data]}]
           (reset! auth-busy? false)
           (if (or ok (= status 401))
             (do
               (reset! auth-user nil)
               (reset! auth-modal-open? false)
               (reset! adopt-pending? false)
               (reset! sync-status :idle)
               (when @sync-timer
                 (js/clearTimeout @sync-timer)
                 (reset! sync-timer nil)))
             (reset! auth-error (or (:error data)
                                    "Could not log out. Please try again."))))))))

(defn auth-form-login []
  [:div
   [:h2 {:id "auth-title" :class "howto-title"} "Log in"]
   [:p {:class "auth-sub"} "Sync your daily progress across browsers."]
   [auth-banners]
   [:form {:class "auth-form"
           :noValidate true
           :on-submit (fn [e] (.preventDefault e) (submit-login!))}
    [auth-input "Email" "auth-email" "email" auth-email "email" :email]
    [auth-input "Password" "auth-password" "password" auth-password "current-password" :password]
    [turnstile-slot]
    [:button {:type "submit"
              :class "primary-button auth-submit"
              :disabled @auth-busy?}
     (if @auth-busy? "Logging in…" "Log in")]]
   [:div {:class "auth-links"}
    [:button {:type "button" :class "link-button"
              :on-click #(open-auth-view! :register)}
     "Create an account"]
    [:button {:type "button" :class "link-button"
              :on-click #(open-auth-view! :forgot)}
     "Forgot password?"]]])

(defn auth-form-register []
  [:div
   [:h2 {:id "auth-title" :class "howto-title"} "Create account"]
   [:p {:class "auth-sub"} "Verify your email to finish signing up."]
   [auth-banners]
   [:form {:class "auth-form"
           :noValidate true
           :on-submit (fn [e] (.preventDefault e) (submit-register!))}
    [auth-input "Email" "auth-email" "email" auth-email "email" :email]
    [auth-input "Username" "auth-username" "text" auth-username "username" :username]
    [auth-input "Password" "auth-password" "password" auth-password "new-password" :password]
    [auth-input "Confirm password" "auth-confirm-password" "password"
     auth-confirm-password "new-password" :confirm-password]
    [turnstile-slot]
    [:button {:type "submit"
              :class "primary-button auth-submit"
              :disabled @auth-busy?}
     (if @auth-busy? "Creating account…" "Create account")]]
   [:div {:class "auth-links"}
    [:button {:type "button" :class "link-button"
              :on-click #(open-auth-view! :login)}
     "Already have an account? Log in"]]])

(defn auth-form-forgot []
  [:div
   [:h2 {:id "auth-title" :class "howto-title"} "Reset password"]
   [:p {:class "auth-sub"} "Enter your email and we'll send a reset link."]
   [auth-banners]
   [:form {:class "auth-form"
           :noValidate true
           :on-submit (fn [e] (.preventDefault e) (submit-forgot!))}
    [auth-input "Email" "auth-email" "email" auth-email "email" :email]
    [turnstile-slot]
    [:button {:type "submit"
              :class "primary-button auth-submit"
              :disabled @auth-busy?}
     (if @auth-busy? "Sending…" "Send reset link")]]
   [:div {:class "auth-links"}
    [:button {:type "button" :class "link-button"
              :on-click #(open-auth-view! :login)}
     "Back to log in"]]])

(defn auth-form-reset []
  [:div
   [:h2 {:id "auth-title" :class "howto-title"} "Choose a new password"]
   [:p {:class "auth-sub"} "Enter a new password for your account."]
   [auth-banners]
   [:form {:class "auth-form"
           :noValidate true
           :on-submit (fn [e] (.preventDefault e) (submit-reset!))}
    [auth-input "New password" "auth-password" "password" auth-password "new-password" :password]
    [auth-input "Confirm password" "auth-confirm-password" "password"
     auth-confirm-password "new-password" :confirm-password]
    [turnstile-slot]
    [:button {:type "submit"
              :class "primary-button auth-submit"
              :disabled @auth-busy?}
     (if @auth-busy? "Updating…" "Update password")]]
   [:div {:class "auth-links"}
    [:button {:type "button" :class "link-button"
              :on-click #(open-auth-view! :login)}
     "Back to log in"]]])

(defn auth-form-verify-sent []
  [:div
   [:h2 {:id "auth-title" :class "howto-title"} "Verify your email"]
   [:p {:class "auth-sub"}
    (if (seq @auth-email)
      (str "We sent a verification link to " @auth-email ".")
      "Check your inbox for a verification link.")]
   [auth-banners]
   [:div {:class "auth-form"}
    [turnstile-slot]
    [:button {:type "button"
              :class "ghost-button auth-submit-secondary"
              :disabled @auth-busy?
              :on-click submit-resend-verification!}
     (if @auth-busy? "Sending…" "Resend verification email")]]
   [:div {:class "auth-links"}
    [:button {:type "button" :class "link-button"
              :on-click #(open-auth-view! :login)}
     "Back to log in"]]])

(defn auth-form-reset-sent []
  [:div
   [:h2 {:id "auth-title" :class "howto-title"} "Check your email"]
   [auth-banners]
   [:div {:class "auth-links auth-links--center"}
    [:button {:type "button" :class "primary-button auth-submit"
              :on-click #(open-auth-view! :login)}
     "Back to log in"]]])

(defn auth-form-verify-result []
  [:div
   [:h2 {:id "auth-title" :class "howto-title"}
    (if @auth-verify-ok? "Email verified" "Verification failed")]
   [auth-banners]
   [:div {:class "auth-links auth-links--center"}
    [:button {:type "button" :class "primary-button auth-submit"
              :on-click #(open-auth-view! :login)}
     "Go to log in"]]])

(defn auth-account-view []
  [:div
   [:h2 {:id "auth-title" :class "howto-title"} "Account"]
   (when @auth-user
     [:div {:class "account-details"}
      [:p {:class "account-name"} (:username @auth-user)]
      [:p {:class "account-email"} (:email @auth-user)]])
   [:p {:class "auth-sub"}
    "Daily progress, stats, and theme/mode preferences sync across browsers while you're logged in."]
   (when @auth-user
     [:p {:class "account-sync-status"}
      "Sync status: "
      (case @sync-status
        :synced "Synced"
        :syncing "Syncing…"
        :pending "Saved locally — will sync when online."
        "Saved locally — will sync when online.")])
   [auth-banners]
   [:div {:class "auth-form"}
    [:button {:type "button"
              :class "ghost-button auth-submit-secondary"
              :disabled @auth-busy?
              :on-click logout!}
     (if @auth-busy? "Logging out…" "Log out")]]])

(defn auth-modal []
  (when @auth-modal-open?
    [:div {:class "overlay" :on-click close-auth-modal!}
     [:div {:class "auth-container"
            :role "dialog"
            :aria-modal "true"
            :aria-labelledby "auth-title"
            :on-click (fn [e] (.stopPropagation e))}
      [:button {:type "button" :class "modal-close"
                :aria-label "Close account dialog" :title "Close"
                :on-click close-auth-modal!} "×"]
      [:div {:class "auth-content"}
       (when @auth-busy?
         (case @auth-view
           :verify-result [:p {:class "auth-loading" :role "status"} "Verifying your email…"]
           nil))
       (case @auth-view
         :login [auth-form-login]
         :register [auth-form-register]
         :forgot [auth-form-forgot]
         :reset [auth-form-reset]
         :verify-sent [auth-form-verify-sent]
         :reset-sent [auth-form-reset-sent]
         :verify-result (when-not @auth-busy? [auth-form-verify-result])
         :account [auth-account-view]
         [auth-form-login])]]]))

(defn sync-status-text []
  (case @sync-status
    :synced "Synced"
    :syncing "Syncing…"
    :pending "Saved locally — will sync when online."
    :offline "Saved locally — will sync when online."
    ""))

(defn account-controls []
  [:div {:class "account-controls"}
   (when (and @auth-user (not= @sync-status :idle))
     [:span {:class (str "sync-status"
                         (when (not= @sync-status :synced)
                           " sync-status--pending"))
             :role "status"}
      (sync-status-text)])
   [:button {:type "button"
             :class "profile-button"
             :title (if @auth-user "Account" "Log in")
             :on-click (fn []
                         (if @auth-user
                           (open-auth-view! :account)
                           (open-auth-view! :login)))}
    [:span {:class "profile-avatar" :aria-hidden "true"}
     [:svg {:viewBox "0 0 24 24" :width "18" :height "18" :fill "none"
            :stroke "currentColor" :stroke-width "2"
            :stroke-linecap "round" :stroke-linejoin "round"}
      [:circle {:cx "12" :cy "8" :r "4"}]
      [:path {:d "M4 20c0-4 3.6-6 8-6s8 2 8 6"}]]]
    [:span {:class "profile-name"}
     (if @auth-user (:username @auth-user) "Log in")]]])

(defn hash-token [name]
  (try
    (let [hash (.-hash js/window.location)
          prefix (str "#" name "=")]
      (when (str/starts-with? hash prefix)
        (let [token (js/decodeURIComponent (subs hash (count prefix)))]
          (when (seq token) token))))
    (catch :default _ nil)))

(defn clear-url-hash! []
  (try
    (let [url (js/URL. (.-href js/window.location))]
      (set! (.-hash url) "")
      (.replaceState js/history nil "" (.toString url)))
    (catch :default _ nil)))

(defn handle-auth-url-tokens! []
  (when-let [token (hash-token "verify")]
    (clear-url-hash!)
    (reset! auth-view :verify-result)
    (reset! auth-modal-open? true)
    (reset! auth-busy? true)
    (reset! auth-error nil)
    (reset! auth-message nil)
    (-> (api-request! "/api/auth/verify" {:method "POST" :body {:token token}})
        (.then
         (fn [{:keys [ok data]}]
           (reset! auth-busy? false)
           (reset! auth-verify-ok? ok)
           (reset! auth-message
                   (or (if ok (:message data) (:error data))
                       (if ok "Email verified. You can log in now."
                           "This verification link is invalid or has expired.")))))))
  (when-let [token (hash-token "reset")]
    (clear-url-hash!)
    (reset! auth-reset-token token)
    (reset! auth-view :reset)
    (reset! auth-modal-open? true)
    (reset! auth-busy? false)
    (reset! auth-error nil)
    (reset! auth-message nil)
    (reset! auth-password "")
    (reset! auth-confirm-password "")
    (reset-turnstile!)))

(defn load-auth-config! []
  (-> (api-request! "/api/config")
      (.then (fn [{:keys [ok data]}]
               (when (and ok data (:turnstile_site_key data))
                 (reset! turnstile-site-key (:turnstile_site_key data)))))))

(defn init-auth! []
  (load-auth-config!)
  (handle-auth-url-tokens!)
  (-> (api-request! "/api/auth/me")
      (.then (fn [{:keys [ok data]}]
               (when (and ok data (:user data))
                 (reset! auth-user (:user data))
                 (when (= @data-state :ready)
                   (sync-now!)))))))

;; ---------------------------------------------------------------------------
;; Navigation and onboarding

(defn stored-onboarded? []
  (= "1" (safe-get-item "boardle-onboarded")))

(def howto-open? (atom (not (stored-onboarded?))))

(defn mark-onboarded! []
  (safe-set-item! "boardle-onboarded" "1"))

(defn close-howto! []
  (reset! howto-open? false)
  (mark-onboarded!))

(defn how-to-play []
  (when @howto-open?
    [:div {:class "overlay" :on-click close-howto!}
     [:div {:class "howto-modal"
            :role "dialog"
            :aria-modal "true"
            :aria-labelledby "howto-title"
            :on-click (fn [e] (.stopPropagation e))}
      [:button {:type "button" :class "modal-close"
                :aria-label "Close how to play" :title "Close"
                :autoFocus true
                :on-click close-howto!} "×"]
      [:div {:class "howto-content"}
       [:h2 {:id "howto-title" :class "howto-title"} "How to play?"]
       [:p "Boardle is a Wordle-style guessing game. Find the hidden game from the BGG Top 100 in up to five guesses."]
       [:ul {:class "howto-list"}
        [:li "A blue card with a " [feedback-icon "✅"] " check means the value matches the hidden game exactly."]
        [:li "The " [feedback-icon "⬆️"] " and " [feedback-icon "⬇️"] " arrows show whether the hidden game's value is higher or lower than your guess."]
        [:li "For rank, #1 is best. The label tells you whether the answer is slightly, clearly, or much better or worse."]
        [:li "Theme chips list a guess's themes and highlight the ones shared with the hidden game (BGG categories plus curated BGG families). Weight is BGG's complexity rating, shown to one decimal place."]
        [:li "After three guesses you can reveal one hint. Daily mode resets at midnight in Brasília time (BRT)."]
        [:li "When the game ends you can copy your result, share a spoiler-free image, or send a challenge link."]
        [:li "Past dailies are available in the Archive. Replays do not affect your stats."]]
       [:button {:type "button" :class "primary-button" :on-click close-howto!}
        "Got it"]]]]))

;; ---------------------------------------------------------------------------
;; PWA install

(defn standalone-mode? []
  (try
    (or (boolean (.-matches (js/matchMedia "(display-mode: standalone)")))
        (true? (.-standalone js/navigator)))
    (catch :default _ false)))

(defn ios-device? []
  (try
    (let [ua (or (.-userAgent js/navigator) "")
          platform (or (.-platform js/navigator) "")
          touch-points (or (.-maxTouchPoints js/navigator) 0)]
      (boolean
       (or (re-find #"iPad|iPhone|iPod" ua)
           (and (= platform "MacIntel") (> touch-points 1)))))
    (catch :default _ false)))

(defn dismiss-install-hint! []
  (reset! install-hint-dismissed? true)
  (safe-set-item! "boardle-install-hint-dismissed" "1"))

(defn install-app! []
  (when-let [prompt @install-prompt]
    (try
      (-> (.prompt prompt)
          (.then (fn [_] (.-userChoice prompt)))
          (.then (fn [_] (dismiss-install-hint!)))
          (.catch (fn [_] nil)))
      (catch :default _ nil))
    (reset! install-prompt nil)))

(defonce install-listeners
  (do
    (.addEventListener js/window "beforeinstallprompt"
      (fn [event]
        (try
          (.preventDefault event)
          (reset! install-prompt event)
          (catch :default _ nil))))
    (.addEventListener js/window "appinstalled"
      (fn []
        (reset! install-prompt nil)
        (reset! install-hint-dismissed? true)))
    true))

(defn install-banner []
  (when (and (not (standalone-mode?))
             (not @install-hint-dismissed?)
             (or (ios-device?)
                 (and @install-prompt (mobile-layout?))))
    [:div {:class "install-banner" :role "region" :aria-label "Install Boardle"}
     [:div {:class "install-banner-copy"}
      [:strong "Install Boardle"]
      [:span (if @install-prompt
               "Add it to your home screen for quick, offline play."
               "Tap Share, then Add to Home Screen for quick, offline play.")]]
     [:div {:class "install-banner-actions"}
      (when @install-prompt
        [:button {:type "button" :class "primary-button install-button"
                  :on-click install-app!}
         "Install"])
      [:button {:type "button" :class "ghost-button"
                :on-click dismiss-install-hint!}
       "Not now"]]]))

(defn mode-switch []
  [:div {:class "mode-switch" :role "group" :aria-label "Game mode"}
   [:button {:type "button"
             :class (str "mode-button"
                         (when (and (= @mode :daily) (nil? @archive-date))
                           " mode-button--active"))
             :aria-pressed (and (= @mode :daily) (nil? @archive-date))
             :on-click #(set-mode! :daily)}
    "Daily"]
   [:button {:type "button"
             :class (str "mode-button"
                         (when (= @mode :free) " mode-button--active"))
             :aria-pressed (= @mode :free)
             :on-click #(set-mode! :free)}
    "Free play"]])

(defn theme-icon [preference]
  (case preference
    :light
    [:svg {:viewBox "0 0 24 24" :width "18" :height "18" :fill "none"
           :stroke "currentColor" :stroke-width "2"
           :stroke-linecap "round" :stroke-linejoin "round"
           :aria-hidden "true"}
     [:circle {:cx "12" :cy "12" :r "4"}]
     [:path {:d "M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"}]]
    :dark
    [:svg {:viewBox "0 0 24 24" :width "18" :height "18" :fill "none"
           :stroke "currentColor" :stroke-width "2"
           :stroke-linecap "round" :stroke-linejoin "round"
           :aria-hidden "true"}
     [:path {:d "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"}]]
    [:svg {:viewBox "0 0 24 24" :width "18" :height "18" :fill "none"
           :stroke "currentColor" :stroke-width "2"
           :stroke-linecap "round" :stroke-linejoin "round"
           :aria-hidden "true"}
     [:rect {:x "2" :y "3" :width "20" :height "14" :rx "2"}]
     [:path {:d "M8 21h8M12 17v4"}]]))

(defn theme-preference-label [preference]
  (case preference
    :light "Light"
    :dark "Dark"
    :system "System"
    "System"))

(defn theme-option [preference label]
  (let [selected? (= @theme-preference preference)]
    [:button {:type "button"
              :class (str "theme-option"
                          (when selected? " theme-option--active"))
              :role "menuitemradio"
              :aria-checked (if selected? "true" "false")
              :on-click (fn []
                          (set-theme-preference! preference)
                          (reset! theme-menu-open? false))}
     (theme-icon preference)
     [:span {:class "theme-option-label"} label]
     (when selected?
       [:span {:class "theme-option-check" :aria-hidden "true"} "✓"])]))

(defn toggle-theme-menu! []
  (if @theme-menu-open?
    (reset! theme-menu-open? false)
    (let [button (js/document.getElementById "theme-toggle-button")
          rect (when button (.getBoundingClientRect button))]
      (reset! theme-popover-side
              (if (and rect (< (.-left rect) 170)) :right :left))
      (reset! theme-menu-open? true))))

(defn theme-toggle []
  (let [preference (if (contains? #{:light :dark :system} @theme-preference)
                     @theme-preference
                     :system)
        label (theme-preference-label preference)]
    [:div {:class "theme-switcher"}
     [:button {:id "theme-toggle-button"
               :type "button"
               :class "icon-button"
               :aria-label (str "Color theme: " label)
               :title "Change color theme"
               :aria-haspopup "menu"
               :aria-expanded (if @theme-menu-open? "true" "false")
               :on-click toggle-theme-menu!}
      (theme-icon preference)]
     (when @theme-menu-open?
       [:div {:class "theme-popover-backdrop"
              :on-click #(reset! theme-menu-open? false)}]
       [:div {:class (str "theme-popover theme-popover--"
                          (name @theme-popover-side))
              :role "menu"
              :aria-label "Color theme"}
        (theme-option :light "Light")
        (theme-option :dark "Dark")
        (theme-option :system "System")])]))

;; ---------------------------------------------------------------------------
;; Panels

(defn sidebar []
  (let [attrs (matched-attributes)
        matched (matched-themes)]
    [:aside {:class "sidebar"}
     [:section {:class "panel" :aria-live "polite"}
      [:h2 {:class "panel-title"} "Correct so far"]
      (if (and (empty? attrs) (empty? matched))
        [:p {:class "panel-empty"} "No matches yet. Start guessing to narrow it down."]
        [:div
         (when (seq attrs)
           [:ul {:class "fact-list"}
            (for [[label value] attrs]
              [:li {:key label :class "fact"}
               [:span {:class "fact-check"} "✓"]
               [:span {:class "fact-label"} label]
               [:span {:class "fact-value"} value]])])
         (when (seq matched)
           [:div {:class "fact-group"}
            [:h3 {:class "fact-heading"} "Themes"]
            [:div {:class "themes themes-sidebar"}
             (for [theme matched]
               [:span {:key theme :class "theme-chip theme-match"} theme])]])])]]))

(defn search-panel []
  [:section {:class (str "search-panel"
                         (when @endgame-state " search-panel--deprecated"))}
   [:div {:class "search-heading"}
    [:label {:class "search-label" :for "game-search"}
     (if @endgame-state "Game over" "Guess a game")]
    (when @endgame-state
      [:span {:class "search-deprecated-badge"} "Search disabled"])]
   (when @endgame-state
     [:p {:class "search-deprecated-note"}
      "The game is finished — see the answer below."])
   (when (and (not @endgame-state) (>= (count @guesses) 3) (nil? @hint))
     [:div {:class "hint-action"}
      [:button {:type "button" :class "ghost-button hint-button"
                :on-click use-hint!}
       "Reveal a hint"]])
   (when @hint
     [:div {:class "hint-panel" :aria-live "polite"}
      [:span {:class "hint-label"} (str (:label @hint) " hint")]
      [:span {:class "hint-text"} (:text @hint)]])
   (when @guess-error
     [:p {:class "guess-error" :role "status"} @guess-error])
   [:> Select {:key (str (:id @chosen-game) "-" (count @guesses))
               :options (select-bg-options)
               :classNamePrefix "bg-select"
               :inputId "game-search"
               :aria-label "Search board games"
               :placeholder (if @endgame-state
                              "Search disabled"
                              "Search board games...")
               :isSearchable true
               :autoFocus (not (mobile-layout?))
               :isDisabled (boolean @endgame-state)
               :menuShouldScrollIntoView false
               :captureMenuScroll true
               :closeMenuOnSelect true
               :isValidNewOption (fn [] nil)
               :onFocus search-panel-into-view!
               :on-change (fn [e] (check-guess (-> e .-value)))}]])

(defn ready-page []
  (let [carried? (carried-over-daily?)]
    [:div {:class "layout"}
     [:main {:class "main"}
      [:div {:class "mode-bar"}
       [mode-switch]
       [:span {:class "mode-hint"}
        (cond
          @custom-game? "Custom challenge"
          @archive-date [:span (str "Archive · " (format-date @archive-date))]
          (= @mode :daily) [:span (str "Daily challenge · " (format-date @daily-date)
                                      (if carried? " · new puzzle ready" " · "))
                            (when-not carried? [countdown-label])]
          :else "Random game · play as many as you like")]]
      [search-panel]
      [answer-card]
      [:div {:class "guesses"}
       (map render-guess (visible-guesses))]]
     [sidebar]]))

(defn loading-page []
  [:div {:class "layout"}
   [:main {:class "main"}
    [:section {:class "search-panel"}
     (if (= @data-state :error)
       [:div {:class "load-error" :role "alert"}
        [:h2 {:class "panel-title"} "Could not load the game data"]
        [:p {:class "panel-empty"} @load-error]
        [:button {:type "button" :class "primary-button" :on-click load-data!}
         "Try again"]]
       [:p {:class "panel-empty"} "Loading games…"])]]
   [:aside {:class "sidebar"}]])

(defn home-page []
  [:div
   (when (and @endgame-state @modal-open?)
     [:div {:class "overlay" :on-click #(reset! modal-open? false)}
      (render-endgame @endgame-state)])
   [stats-modal]
   [archive-modal]
   [result-image-modal]
   [how-to-play]
   [auth-modal]

   [:header {:class "site-header"}
    [:div {:class "site-header-brand"}
     [:h1 {:class "wordmark"}
      [:img {:class "wordmark-icon" :src "/logo.svg" :alt "" :width "38" :height "38"}]
      "Boardle"]
     [:p {:class "tagline"}
      [:span {:class "tagline-brand"} "The daily meeple."]
      " Guess the hidden board game from the BGG Top 100 in five tries."]]
    [account-controls]
    [:div {:class "header-actions"}
     (when (and (= @mode :free) (= @data-state :ready) (not @custom-game?))
       [:button {:type "button" :class "ghost-button"
                 :on-click play-again!}
        "New game"])
     (when (and (not @endgame-state) @chosen-game (pos? (count @guesses)))
       [:button {:type "button" :class "ghost-button" :on-click give-up!}
        "Give up"])
     (when @endgame-state
       [:button {:type "button" :class "ghost-button"
                 :on-click (fn [] (reset! modal-open? true))}
        "Show result"])
     (when @archive-date
       [:button {:type "button" :class "ghost-button"
                 :on-click back-to-today!}
        "Back to today"])
     (when (= @data-state :ready)
       [:button {:type "button" :class "ghost-button"
                 :on-click (fn [] (reset! archive-open? true))}
        "Archive"])
     [:button {:type "button" :class "ghost-button"
               :on-click (fn [] (reset! stats-open? true))}
      "Stats"]
     [:button {:type "button" :class "ghost-button"
               :on-click (fn [] (reset! howto-open? true))}
      "How to play?"]
     [:div {:class "guess-amount"} "Guesses " (count @guesses) "/" max-guesses]
     [theme-toggle]]]

   [install-banner]

   (if (= @data-state :ready)
     [ready-page]
     [loading-page])])

;; ---------------------------------------------------------------------------
;; Initialize app

(defn mount-root []
  (d/render [:div {:class "app"}
             [home-page]
             [:footer {:class "site-footer"}
              (credits)]] (.getElementById js/document "app")))

(defonce escape-listener
  (.addEventListener js/document "keydown"
    (fn [event]
      (when (= (.-key event) "Escape")
        (reset! modal-open? false)
        (reset! stats-open? false)
        (reset! archive-open? false)
        (reset! image-open? false)
        (reset! theme-menu-open? false)
        (when @howto-open? (close-howto!))
        (when @auth-modal-open? (close-auth-modal!))))))

(defn initial-entry-source []
  (cond
    (url-param "c") "challenge"
    (url-param "d") "archive"
    (url-param "seed") "seed"
    (= (stored-mode) :free) "free"
    :else "direct"))

(defn initial-analytics-mode []
  (cond
    (url-param "c") "challenge"
    (url-param "d") "archive"
    (url-param "seed") "free"
    (= (stored-mode) :free) "free"
    :else "daily"))

(defn register-service-worker! []
  (try
    (when (and (exists? js/navigator)
               (some? (.-serviceWorker js/navigator)))
      (-> (.register (.-serviceWorker js/navigator) "/sw.js")
          (.catch (fn [_] nil))))
    (catch :default _ nil)))

(defn ^:export init! []
  (apply-theme!)
  (mount-root)
  (try
    (analytics/init! {:entry-source (initial-entry-source)
                      :mode (initial-analytics-mode)})
    (catch :default _ nil))
  (register-service-worker!)
  (init-auth!)
  (load-data!))
