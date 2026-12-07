(ns boardly.core
  (:require [reagent.core :refer [atom]]
            [reagent.dom :as d]
            [cljs.reader :as reader]
            ["react-select/creatable" :default Select]
            [boardly.bgs :refer [bgs] :rename {bgs raw-bgs}]
            [boardly.mechanics :refer [mechanics]]))

(def bgs
  (mapv (fn [g] (assoc g :mechanics (get mechanics (:id g) []))) raw-bgs))

(def guesses (atom []))
(def endgame-state (atom nil))
(def modal-open? (atom false))
(def max-guesses 5)

(defn brt-date []
  (let [formatter (js/Intl.DateTimeFormat.
                   "en-CA"
                   #js {:timeZone "America/Sao_Paulo"
                        :year "numeric"
                        :month "2-digit"
                        :day "2-digit"})]
    (.format formatter (js/Date.))))

;; 32-bit FNV-1a hash. Used to turn the BRT date into a stable game index.
(defn date-hash [s]
  (loop [i 0 h 2166136261]
    (if (< i (.-length s))
      (recur (inc i)
             (bit-and (js/Math.imul (bit-xor h (.charCodeAt s i)) 16777619)
                      0xffffffff))
      h)))

(defn daily-game-for [date]
  (nth bgs (mod (date-hash (str "boardly:" date)) (count bgs))))

(def daily-date (atom (brt-date)))

(defn stored-mode []
  (try
    (if (= (.getItem js/localStorage "boardly-mode") "free") :free :daily)
    (catch :default _ :daily)))

(def mode (atom (stored-mode)))

(def chosen-game
  (atom (if (= @mode :free)
          (rand-nth bgs)
          (daily-game-for @daily-date))))

(defn reset-game! [game]
  (reset! chosen-game game)
  (reset! guesses [])
  (reset! endgame-state nil)
  (reset! modal-open? false))

(def daily-storage-key "boardly-daily")

(defn read-daily-state []
  (try
    (when-let [raw (.getItem js/localStorage daily-storage-key)]
      (let [data (reader/read-string raw)]
        (when (= (:date data) @daily-date) data)))
    (catch :default _ nil)))

(defn write-daily-state! []
  (when (= @mode :daily)
    (try
      (.setItem js/localStorage daily-storage-key
                (pr-str {:date @daily-date
                         :game-id (:id @chosen-game)
                         :guesses (mapv :id @guesses)
                         :state @endgame-state}))
      (catch :default _ nil))))

(defn clear-daily-state! []
  (try
    (.removeItem js/localStorage daily-storage-key)
    (catch :default _ nil)))

(defn restore-daily! []
  (if-let [{:keys [state game-id] stored-guesses :guesses} (read-daily-state)]
    (do
      (reset! chosen-game
              (or (first (filter #(= (:id %) game-id) bgs))
                  (daily-game-for @daily-date)))
      (reset! guesses
              (->> stored-guesses
                   (keep (fn [id]
                           (when-let [game (first (filter #(= (:id %) id) bgs))]
                             (assoc game ::guess-key (random-uuid)))))
                   vec))
      (reset! endgame-state state)
      (reset! modal-open? false))
    (do
      (clear-daily-state!)
      (reset-game! (daily-game-for @daily-date)))))

(defn refresh-daily! []
  (let [today (brt-date)]
    (when (not= today @daily-date)
      (reset! daily-date today)
      (when (= @mode :daily)
        (restore-daily!)))))

(defn set-mode! [new-mode]
  (when (not= new-mode @mode)
    (reset! mode new-mode)
    (try
      (.setItem js/localStorage "boardly-mode" (name new-mode))
      (catch :default _ nil))
    (refresh-daily!)
    (if (= new-mode :daily)
      (restore-daily!)
      (reset-game! (rand-nth bgs)))))

(when (= @mode :daily)
  (restore-daily!))

(defonce daily-timer
  (js/setInterval refresh-daily! 60000))

(defonce daily-listeners
  (do
    (.addEventListener js/document "visibilitychange"
      (fn []
        (when (= (.-visibilityState js/document) "visible")
          (refresh-daily!))))
    (.addEventListener js/window "focus"
      (fn [] (refresh-daily!)))
    true))

(defn current-theme []
  (or (.getAttribute js/document.documentElement "data-theme") "light"))

(def theme (atom (current-theme)))

(defn toggle-theme []
  (let [next-theme (if (= @theme "dark") "light" "dark")]
    (reset! theme next-theme)
    (.setAttribute js/document.documentElement "data-theme" next-theme)
    (try
      (.setItem js/localStorage "boardly-theme" next-theme)
      (catch :default _ nil))))

(defn close-modal []
  (reset! modal-open? false))

(defn bg-option-format [bg]
  {:value (:id bg) :label (str (:name bg) " (" (:yearpublished bg) ")")})

(def select-bg-options
  (->> bgs
       (map bg-option-format)
       (sort-by :label)))

(defn check-guess [guess-id]
  (when (and guess-id (not @endgame-state))
    (let [guess (first (filter (fn [bg] (= (:id bg) guess-id)) bgs))]
      (swap! guesses conj (assoc guess ::guess-key (random-uuid)))
      (if (= guess @chosen-game)
        (do
          (reset! endgame-state :won)
          (reset! modal-open? true))
        (when (>= (count @guesses) max-guesses)
          (reset! endgame-state :lost)
          (reset! modal-open? true)))
      (write-daily-state!))))

(defn attribute-feedback [attribute value baseline]
  (let [v (int value)
        b (int baseline)
        rank? (= "Rank" attribute)]
    (cond
      (= v b)
      {:arrow "✅" :title "Exact match"}

      rank?
      (if (> v b)
        {:arrow "⬆️"
         :label "Better rank"
         :title "The answer is ranked higher (a smaller BGG rank number)."}
        {:arrow "⬇️"
         :label "Worse rank"
         :title "The answer is ranked lower (a larger BGG rank number)."})

      :else
      (if (< v b)
        {:arrow "⬆️"
         :label "Higher"
         :title "The answer's value is higher than this guess."}
        {:arrow "⬇️"
         :label "Lower"
         :title "The answer's value is lower than this guess."}))))

(defn attribute-card [attribute value baseline]
  (let [{:keys [arrow label title]} (attribute-feedback attribute value baseline)]
    [:div {:key attribute
           :class (str "guess-attr" (when (= (int value) (int baseline)) " attr-match"))
           :title title}
     [:div {:class "attr-label"} attribute]
     [:div {:class "attr-value"} value]
     [:div {:class "attr-hint"} (str arrow (when label (str " " label)))]]))

(def guess-attrs
  {:rank          "Rank"
   :minplayers    "Min Players"
   :maxplayers    "Max Players"
   :playingtime   "Play Time"
   :yearpublished "Year"})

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
  (->> @guesses
       (mapcat (fn [g]
                 (for [a (keys guess-attrs)
                       :when (= (a g) (a @chosen-game))]
                   [(a guess-attrs) (a g)])))
       (distinct)))

(defn matched-mechanics []
  (let [hidden (set (:mechanics @chosen-game))]
    (->> @guesses
         (mapcat :mechanics)
         (filter hidden)
         (distinct))))

(defn mechanics-row [game baseline]
  (when (seq (:mechanics game))
    (let [matches (set (:mechanics baseline))]
      [:div {:class "mechanics"}
       (for [mechanic (:mechanics game)]
         [:span {:key mechanic
                 :class (str "mechanic-chip"
                             (when (contains? matches mechanic) " mechanic-match"))}
          mechanic])])))

(defn render-guess [g]
  [:article {:key (str (::guess-key g)) :class "guess"}
   [:div {:class "guess-head"}
    [:img {:src (:image g) :class "guess-cover" :alt (:name g) :loading "lazy"}]
    [:div
     [:div {:class "guess-name"} (:name g)]
     [:div {:class "guess-sub"}
      (str "#" (:rank g) " · " (:yearpublished g) " · ")
      [bgg-link g "BGG ↗"]]]]
   [:div {:class "attr-container"}
    (map (fn [a] (attribute-card (a guess-attrs) (a g) (a @chosen-game))) (keys guess-attrs))]
   (mechanics-row g @chosen-game)])

(defn answer-facts []
  [:div {:class "answer-facts"}
   [:div {:class "attr-container"}
    (map (fn [a] (attribute-card (a guess-attrs) (a @chosen-game) (a @chosen-game))) (keys guess-attrs))]
   (mechanics-row @chosen-game nil)])

(defn credits []
  [:p {:class "credits"} "made with ❤️ by "
   [:a {:href "https://github.com/strobelt"} "strobelt"]])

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

(defn mode-switch []
  [:div {:class "mode-switch" :role "group" :aria-label "Game mode"}
   [:button {:type "button"
             :class (str "mode-button" (when (= @mode :daily) " mode-button--active"))
             :aria-pressed (= @mode :daily)
             :on-click #(set-mode! :daily)}
    "Daily"]
   [:button {:type "button"
             :class (str "mode-button" (when (= @mode :free) " mode-button--active"))
             :aria-pressed (= @mode :free)
             :on-click #(set-mode! :free)}
    "Free play"]])

(defn how-to-play []
  [:details {:class "howto"}
   [:summary {:class "howto-summary"} "How to play"]
   [:div {:class "howto-body"}
    [:p "Boardly is a Wordle-style guessing game. Find the hidden game from the BGG Top 100 in up to five guesses."]
    [:ul {:class "howto-list"}
     [:li "Green means the value matches the hidden game exactly."]
     [:li "⬆️ and ⬇️ show whether the hidden game's value is higher or lower than your guess."]
     [:li "For rank, #1 is best. “Better rank” means the hidden game has a smaller BGG rank number."]
     [:li "Daily mode gives everyone the same puzzle and resets at midnight in Brasília time (BRT)."]]]])

(defn theme-toggle []
  (let [dark? (= @theme "dark")]
    [:button {:type "button"
              :class "icon-button"
              :aria-label (if dark? "Switch to light mode" "Switch to dark mode")
              :title (if dark? "Switch to light mode" "Switch to dark mode")
              :on-click toggle-theme}
     (if dark?
       [:svg {:viewBox "0 0 24 24" :width "18" :height "18" :fill "none"
              :stroke "currentColor" :stroke-width "2"
              :stroke-linecap "round" :stroke-linejoin "round"}
        [:circle {:cx "12" :cy "12" :r "4"}]
        [:path {:d "M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"}]]
       [:svg {:viewBox "0 0 24 24" :width "18" :height "18" :fill "none"
              :stroke "currentColor" :stroke-width "2"
              :stroke-linecap "round" :stroke-linejoin "round"}
        [:path {:d "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"}]])]))

(defn sidebar []
  (let [attrs (matched-attributes)
        matched (matched-mechanics)]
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
            [:h3 {:class "fact-heading"} "Mechanics"]
            [:div {:class "mechanics mechanics-sidebar"}
             (for [mechanic matched]
               [:span {:key mechanic :class "mechanic-chip mechanic-match"} mechanic])]])])]]))

(defn render-endgame [state]
  [:div {:key (:id @chosen-game) :class "endgame"
         :on-click (fn [e] (.stopPropagation e))}
   [:div {:class "game-container"}
    [:button {:type "button" :class "modal-close"
              :aria-label "Close result" :title "Close"
              :on-click close-modal} "×"]
    [:div {:class "endgame-badge"} (if (= state :won) "🎉" "😅")]
    [:h2 {:class "endgame-title"}
     (if (= state :won) "You got it!" "Better luck next time")]
    [:p {:class "endgame-sub"}
     (if (= state :won)
       (str "Solved in " (count @guesses) " guesses")
       "The game was")]
    [:img {:src (:image @chosen-game) :class "game-image" :alt (:name @chosen-game)}]
    [:h3 {:class "endgame-name"} (:name @chosen-game)]
    [:p {:class "answer-meta"}
     (str "#" (:rank @chosen-game) " · " (:yearpublished @chosen-game) " · ")
     [bgg-link @chosen-game "View on BGG ↗"]]
    [answer-facts]
    (if (= @mode :free)
      [:button {:type "button" :class "primary-button"
                :on-click (fn [] (reset-game! (rand-nth bgs)))}
       "Play again"]
      [:p {:class "endgame-note"}
       "A new daily challenge arrives at midnight (BRT)."])
    (credits)]])

(defn answer-card []
  (when @endgame-state
    [:section {:class "answer-card" :aria-live "polite"}
     [:div {:class "answer-card-head"}
      [:span {:class "answer-card-badge"}
       (if (= @endgame-state :won) "🎉" "😅")]
      [:div {:class "answer-card-heading"}
       [:p {:class "answer-card-kicker"} "The answer was"]
       [:h2 {:class "answer-card-title"} (:name @chosen-game)]
       [:p {:class "answer-card-meta"}
        (str "#" (:rank @chosen-game) " · " (:yearpublished @chosen-game) " · ")
        [bgg-link @chosen-game "BGG ↗"]]]]
     [:div {:class "answer-card-body"}
      [:img {:src (:image @chosen-game) :class "answer-card-image"
             :alt (:name @chosen-game)}]
      [answer-facts]]]))

(defn home-page []
  [:div
   (when (and @endgame-state @modal-open?)
     [:div {:class "overlay" :on-click close-modal}
      (render-endgame @endgame-state)])

   [:header {:class "site-header"}
    [:div
     [:h1 {:class "wordmark"} "Boardly"]
     [:p {:class "tagline"} "Guess the hidden board game from the BGG Top 100 in five tries."]]
    [:div {:class "header-actions"}
     (when (= @mode :free)
       [:button {:type "button" :class "ghost-button"
                 :on-click (fn [] (reset-game! (rand-nth bgs)))}
        "New game"])
     (when @endgame-state
       [:button {:type "button" :class "ghost-button"
                 :on-click (fn [] (reset! modal-open? true))}
        "Show result"])
     [:div {:class "guess-amount"} "Guesses " (count @guesses) "/" max-guesses]
     [theme-toggle]]]

   [:div {:class "layout"}
    [:main {:class "main"}
     [:div {:class "mode-bar"}
      [mode-switch]
      [:span {:class "mode-hint"}
       (if (= @mode :daily)
         (str "Daily challenge · " (format-date @daily-date))
         "Random game · play as many as you like")]]
     [how-to-play]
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
      [:> Select {:key (str (:id @chosen-game) "-" (count @guesses))
                  :options select-bg-options
                  :classNamePrefix "bg-select"
                  :inputId "game-search"
                  :placeholder (if @endgame-state
                                 "Search disabled"
                                 "Search board games...")
                  :isSearchable true
                  :autoFocus true
                  :isDisabled (boolean @endgame-state)
                  :menuShouldScrollIntoView false
                  :captureMenuScroll true
                  :closeMenuOnSelect true
                  :isValidNewOption (fn [] nil)
                  :on-change (fn [e] (check-guess (-> e .-value)))}]]
     [answer-card]
     [:div {:class "guesses"}
      (map render-guess (reverse @guesses))]]
    [sidebar]]])

;; -------------------------
;; Initialize app

(defn mount-root []
  (d/render [:div {:class "app"}
             [home-page]
             [:footer {:class "site-footer"}
              (credits)]] (.getElementById js/document "app")))

(defn ^:export init! []
  (mount-root))
