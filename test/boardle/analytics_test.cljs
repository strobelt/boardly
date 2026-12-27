(ns boardle.analytics-test
  (:require [cljs.test :refer [deftest is]]
            [boardle.analytics :as analytics]))

(deftest session-expires-after-thirty-minutes-of-inactivity
  (is (analytics/active-session? 1000 1000))
  (is (analytics/active-session? 1000
                                (+ 1000 analytics/session-timeout-ms -1)))
  (is (not (analytics/active-session? 1000
                                      (+ 1000 analytics/session-timeout-ms))))
  (is (not (analytics/active-session? 1000 999)))
  (is (not (analytics/active-session? nil 1000))))

(deftest generated-ids-are-uuids
  (let [id (analytics/new-id)]
    (is (re-matches #"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
                    id))
    (is (not= id (analytics/new-id)))))

(deftest events-include-identity-and-utc-timezone-fields
  (reset! analytics/player-id "11111111-1111-4111-8111-111111111111")
  (reset! analytics/session-id "22222222-2222-4222-8222-222222222222")
  (let [event (analytics/event-map :round_start
                                   {:mode "daily" :resumed false}
                                   0)]
    (is (= "round_start" (:type event)))
    (is (= @analytics/player-id (:player_id event)))
    (is (= @analytics/session-id (:session_id event)))
    (is (= "1970-01-01T00:00:00.000Z" (:occurred_at event)))
    (is (number? (:tz_offset_min event)))
    (is (= "daily" (:mode event)))
    (is (false? (:resumed event)))))
