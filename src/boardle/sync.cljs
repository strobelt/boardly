(ns boardle.sync
  "Pure mappings between local storage shapes and the account sync API.")

(defn server-stats->local [stats]
  {:played (or (:played stats) 0)
   :wins (or (:wins stats) 0)
   :streak (or (:streak stats) 0)
   :max-streak (or (:max_streak stats) 0)
   :distribution (vec (or (:distribution stats) [0 0 0 0 0]))
   :last-date (:last_date stats)
   :last-won-date (:last_won_date stats)})

(defn local-state->server
  "Convert the local boardle-daily map into the API's daily payload."
  [{:keys [date game-id guesses state hint gave-up? updated-at]}]
  {:date date
   :game_id game-id
   :guesses (vec guesses)
   :state (case state
            :won "won"
            :lost "lost"
            nil)
   :hint (when hint
           {:key (when-let [k (:key hint)] (name k))
            :label (:label hint)
            :text (:text hint)})
   :gave_up (boolean gave-up?)
   :updated_at updated-at})

(defn server-daily->local
  "Convert an API daily row into the local boardle-daily map."
  [daily]
  (when daily
    (let [hint (:hint daily)
          state (:state daily)]
      {:date (:puzzle_date daily)
       :game-id (:game_id daily)
       :guesses (vec (or (:guesses daily) []))
       :state (cond
                (= state "won") :won
                (= state "lost") :lost
                :else nil)
       :hint (when hint
               {:key (when-let [k (:key hint)] (keyword k))
                :label (:label hint)
                :text (:text hint)})
       :gave-up? (boolean (:gave_up daily))
       :updated-at (:updated_at daily)})))

(defn same-daily?
  "True when two local daily state maps describe the same progress. Round
  metadata and timestamps are intentionally ignored."
  [a b]
  (let [normalize (fn [state]
                    (when state
                      {:date (:date state)
                       :game-id (:game-id state)
                       :guesses (vec (:guesses state))
                       :state (:state state)
                       :hint (:hint state)
                       :gave-up? (boolean (:gave-up? state))}))]
    (= (normalize a) (normalize b))))

(defn server-preferences->local [prefs]
  (let [theme (:theme prefs)
        mode (:mode prefs)]
    (cond-> {}
      (contains? #{"light" "dark" "system"} theme)
      (assoc :theme (keyword theme))
      (contains? #{"daily" "free"} mode)
      (assoc :mode (keyword mode)))))

(defn local-preferences->server [theme mode]
  {:theme (name theme)
   :mode (name mode)})

(defn server-preferences-newer?
  "True when server preferences should replace local preferences. A server
  payload older than the local change is stale and must not overwrite it."
  [local-at server-at]
  (or (nil? local-at)
      (and (some? server-at)
           (pos? (compare server-at local-at)))))
