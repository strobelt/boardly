(ns boardle.sync-test
  (:require [cljs.test :refer [deftest is testing]]
            [boardle.sync :as sync]))

(deftest maps-server-stats-to-local-stats
  (is (= {:played 4
          :wins 3
          :streak 2
          :max-streak 3
          :distribution [0 1 1 1 0]
          :last-date "2026-12-04"
          :last-won-date "2026-12-04"}
         (sync/server-stats->local
          {:played 4
           :wins 3
           :streak 2
           :max_streak 3
           :distribution [0 1 1 1 0]
           :last_date "2026-12-04"
           :last_won_date "2026-12-04"})))
  (is (= {:played 0 :wins 0 :streak 0 :max-streak 0
          :distribution [0 0 0 0 0]
          :last-date nil :last-won-date nil}
         (sync/server-stats->local {}))))

(deftest daily-state-round-trips-through-the-api-shape
  (let [local {:date "2026-12-01"
               :game-id "266810"
               :guesses ["224517" "161936"]
               :state :won
               :hint {:key :yearpublished :label "Year" :text "Published in 2020."}
               :gave-up? false
               :round-id "round-1"}
        server (sync/local-state->server (assoc local :updated-at "2026-12-01T12:00:00.000Z"))]
    (is (= "2026-12-01" (:date server)))
    (is (= "266810" (:game_id server)))
    (is (= ["224517" "161936"] (:guesses server)))
    (is (= "won" (:state server)))
    (is (= {:key "yearpublished" :label "Year" :text "Published in 2020."} (:hint server)))
    (is (= false (:gave_up server)))
    (let [api (assoc server :puzzle_date (:date server) :updated_at "2026-12-01T12:00:00.000Z")
          mapped (sync/server-daily->local api)]
      (is (= "2026-12-01" (:date mapped)))
      (is (= :won (:state mapped)))
      (is (= {:key :yearpublished :label "Year" :text "Published in 2020."} (:hint mapped)))
      (is (sync/same-daily? local mapped))
      (is (sync/same-daily? mapped local)))))

(deftest in-progress-daily-maps-without-a-state
  (let [server (sync/local-state->server {:date "2026-12-01"
                                          :game-id "266810"
                                          :guesses ["224517"]
                                          :state nil
                                          :hint nil
                                          :gave-up? false})
        mapped (sync/server-daily->local
                {:puzzle_date "2026-12-01"
                 :game_id "266810"
                 :guesses ["224517"]
                 :state nil
                 :hint nil
                 :gave_up false
                 :updated_at "2026-12-01T12:00:00.000Z"})]
    (is (nil? (:state server)))
    (is (nil? (:hint server)))
    (is (nil? (:state mapped)))
    (is (not (sync/same-daily? nil mapped)))
    (is (sync/same-daily? nil nil))))

(deftest maps-valid-preferences-only
  (is (= {:theme :dark :mode :free}
         (sync/server-preferences->local {:theme "dark" :mode "free"})))
  (is (= {} (sync/server-preferences->local {:theme "neon" :mode "weekly"})))
  (is (= {:theme "system" :mode "daily"}
         (sync/local-preferences->server :system :daily))))

(deftest stale-server-preferences-do-not-overwrite-newer-local-changes
  (is (sync/server-preferences-newer? nil "2026-12-01T12:00:00.000Z"))
  (is (sync/server-preferences-newer? "2026-12-01T12:00:00.000Z"
                                       "2026-12-01T12:00:01.000Z"))
  (is (not (sync/server-preferences-newer? "2026-12-01T12:00:01.000Z"
                                            "2026-12-01T12:00:00.000Z")))
  (is (not (sync/server-preferences-newer? "2026-12-01T12:00:00.000Z"
                                            "2026-12-01T12:00:00.000Z")))
  (is (not (sync/server-preferences-newer? "2026-12-01T12:00:00.000Z" nil))))
