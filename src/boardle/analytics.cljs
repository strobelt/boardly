(ns boardle.analytics
  "Small, fail-open first-party analytics client.

  Events are queued in memory and sent in batches to /api/events. Nothing here
  is allowed to block or break gameplay: storage, network, and serialization
  errors are swallowed.")

(def batch-size 50)
(def flush-interval-ms 15000)
(def session-timeout-ms (* 30 60 1000))

(def player-storage-key "boardle-player-id")
(def session-id-storage-key "boardle-session-id")
(def session-active-storage-key "boardle-session-last-active")

(defonce initialized? (atom false))
(defonce lifecycle-installed? (atom false))
(defonce player-id (atom nil))
(defonce session-id (atom nil))
(defonce session-last-active (atom nil))
(defonce queue (atom []))
(defonce timezone-cache (atom nil))

;; ---------------------------------------------------------------------------
;; Browser helpers

(defn safe-get-item [key]
  (try (.getItem js/localStorage key) (catch :default _ nil)))

(defn safe-set-item! [key value]
  (try (.setItem js/localStorage key value) (catch :default _ nil)))

(defn fallback-uuid []
  (let [hex (apply str (repeatedly 32 #(.toString (js/Math.floor (* 16 (js/Math.random))) 16)))]
    (str (subs hex 0 8) "-"
         (subs hex 8 12) "-4"
         (subs hex 13 16) "-a"
         (subs hex 17 20) "-"
         (subs hex 20 32))))

(defn new-id []
  (try
    (if (and (exists? js/crypto) (some? (.-randomUUID js/crypto)))
      (.randomUUID js/crypto)
      (fallback-uuid))
    (catch :default _
      (fallback-uuid))))

(defn now-ms []
  (.now js/Date))

(defn iso-time [ms]
  (.toISOString (js/Date. ms)))

(defn current-timezone []
  (or @timezone-cache
      (let [tz (try
                 (let [value (.-timeZone (.resolvedOptions (js/Intl.DateTimeFormat.)))]
                   (when (and (string? value) (seq value) (<= (count value) 64))
                     value))
                 (catch :default _ nil))]
        (when tz (reset! timezone-cache tz))
        tz)))

(defn tz-offset-minutes [ms]
  (try
    (.getTimezoneOffset (js/Date. ms))
    (catch :default _ nil)))

(defn active-session? [last-active now]
  (boolean
   (and (number? last-active)
        (not (js/isNaN last-active))
        (<= 0 (- now last-active))
        (< (- now last-active) session-timeout-ms))))

;; ---------------------------------------------------------------------------
;; Event construction and queue

(defn event-map [event-type fields now]
  (merge {:type (name event-type)
          :player_id @player-id
          :session_id @session-id
          :occurred_at (iso-time now)
          :tz_offset_min (tz-offset-minutes now)
          :timezone (current-timezone)}
         fields))

(defn send-with-fetch! [payload]
  (try
    (when (exists? js/fetch)
      (-> (js/fetch "/api/events"
                    #js {:method "POST"
                         :headers #js {"Content-Type" "application/json"}
                         :body payload
                         :keepalive true})
          (.catch (fn [_] nil))))
    (catch :default _ nil)))

(defn send-batch! [events beacon?]
  (try
    (let [payload (js/JSON.stringify (clj->js {:events events}))]
      (if (and beacon?
               (exists? js/navigator)
               (some? (.-sendBeacon js/navigator)))
        (try
          (let [blob (js/Blob. #js [payload] #js {:type "application/json"})]
            (when-not (.sendBeacon js/navigator "/api/events" blob)
              (send-with-fetch! payload)))
          (catch :default _
            (send-with-fetch! payload)))
        (send-with-fetch! payload)))
    (catch :default _ nil)))

(defn flush!
  "Send queued events. Drops them on failure instead of retrying forever, so
  analytics can never pile up or affect gameplay."
  [beacon?]
  (when (seq @queue)
    (let [batch (vec (take batch-size @queue))]
      (swap! queue #(vec (drop (count batch) %)))
      (send-batch! batch beacon?)
      (when (seq @queue)
        (flush! beacon?)))))

(defn enqueue-event-at! [event-type fields now]
  (let [event (event-map event-type fields now)]
    (swap! queue conj event)
    (when (>= (count @queue) batch-size)
      (flush! false))
    event))

;; ---------------------------------------------------------------------------
;; Sessions

(defn ensure-active-session!
  "Rotate the session ID after 30 minutes of inactivity. Returns true when a
  new session was started."
  [now]
  (if (active-session? @session-last-active now)
    (do
      (reset! session-last-active now)
      (safe-set-item! session-active-storage-key (str now))
      false)
    (let [next-session (new-id)]
      (reset! session-id next-session)
      (reset! session-last-active now)
      (safe-set-item! session-id-storage-key next-session)
      (safe-set-item! session-active-storage-key (str now))
      true)))

(defn track!
  "Queue one event. Safe to call at any time; does nothing before init! and
  swallows all errors."
  [event-type fields]
  (try
    (when (and @initialized? @player-id @session-id)
      (let [now (now-ms)
            new-session? (ensure-active-session! now)]
        (when new-session?
          (enqueue-event-at! :session_start {:entry_source "resumed"} now))
        (enqueue-event-at! event-type fields now)))
    (catch :default _ nil)))

;; ---------------------------------------------------------------------------
;; Lifecycle

(defn install-lifecycle! []
  (when (and (not @lifecycle-installed?) (exists? js/window) (exists? js/document))
    (reset! lifecycle-installed? true)
    (.addEventListener js/document "visibilitychange"
      (fn []
        (when (= "hidden" (.-visibilityState js/document))
          (flush! true))))
    (.addEventListener js/window "pagehide"
      (fn [_] (flush! true)))
    (js/setInterval #(flush! false) flush-interval-ms)))

(defn init!
  "Load or create the anonymous player/session identifiers and record a
  session_start for a new session."
  [{:keys [entry-source mode]}]
  (try
    (when-not @initialized?
      (reset! initialized? true)
      (let [now (now-ms)
            stored-player (safe-get-item player-storage-key)
            player (if (and (string? stored-player) (seq stored-player))
                     stored-player
                     (let [id (new-id)]
                       (safe-set-item! player-storage-key id)
                       id))
            stored-session (safe-get-item session-id-storage-key)
            stored-last-active (let [raw (safe-get-item session-active-storage-key)
                                     parsed (when (seq raw) (js/parseFloat raw))]
                                 (when (and (number? parsed) (not (js/isNaN parsed)))
                                   parsed))
            reuse-session? (and (string? stored-session)
                                (seq stored-session)
                                (active-session? stored-last-active now))
            sid (if reuse-session?
                  stored-session
                  (new-id))]
        (reset! player-id player)
        (reset! session-id sid)
        (reset! session-last-active now)
        (safe-set-item! session-id-storage-key sid)
        (safe-set-item! session-active-storage-key (str now))
        (when-not reuse-session?
          (enqueue-event-at! :session_start
                             {:entry_source (or entry-source "direct")
                              :mode mode}
                             now))
        (install-lifecycle!)))
    (catch :default _ nil)))
