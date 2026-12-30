(ns boardle.validation-test
  (:require [cljs.test :refer [deftest is testing]]
            [boardle.validation :as validation]))

(deftest validates-email
  (is (nil? (validation/validate-email "user@example.com")))
  (is (nil? (validation/validate-email "  user@example.com  ")))
  (is (= "Enter a valid email address." (validation/validate-email "")))
  (is (= "Enter a valid email address." (validation/validate-email "   ")))
  (is (= "Enter a valid email address." (validation/validate-email "not-an-email")))
  (is (= "Enter a valid email address." (validation/validate-email "a@b")))
  (is (= "Enter a valid email address."
         (validation/validate-email (str "a@" (apply str (repeat 260 "b")) ".com")))))

(deftest validates-username
  (is (nil? (validation/validate-username "player_1")))
  (is (nil? (validation/validate-username "  abc  ")))
  (is (= "Username must be 3–20 characters using letters, numbers, and underscores."
         (validation/validate-username "ab")))
  (is (= "Username must be 3–20 characters using letters, numbers, and underscores."
         (validation/validate-username "a b c")))
  (is (= "Username must be 3–20 characters using letters, numbers, and underscores."
         (validation/validate-username "player-name")))
  (is (= "Username must be 3–20 characters using letters, numbers, and underscores."
         (validation/validate-username (apply str (repeat 21 "a"))))))

(deftest validates-passwords
  (is (nil? (validation/validate-password "password123")))
  (is (= "Password must be at least 8 characters."
         (validation/validate-password "short")))
  (is (= "Password must be at most 200 characters."
         (validation/validate-password (apply str (repeat 201 "a")))))
  (is (nil? (validation/validate-confirm-password "password123" "password123")))
  (is (= "Passwords do not match."
         (validation/validate-confirm-password "password123" "password124"))))

(deftest builds-login-errors
  (is (= {} (validation/login-errors {:email "user@example.com"
                                      :password "password123"})))
  (is (= {:email "Enter a valid email address."
          :password "Password must be at least 8 characters."}
         (validation/login-errors {:email "bad" :password "short"})))
  (is (= {:email "Enter a valid email address."}
         (validation/login-errors {:email "" :password "password123"}))))

(deftest builds-register-errors
  (is (= {} (validation/register-errors
             {:email "user@example.com"
              :username "player_1"
              :password "password123"
              :confirm-password "password123"})))
  (is (= {:email "Enter a valid email address."
          :username "Username must be 3–20 characters using letters, numbers, and underscores."
          :password "Password must be at least 8 characters."
          :confirm-password "Passwords do not match."}
         (validation/register-errors
          {:email "nope"
           :username "x"
           :password "short"
           :confirm-password "other"})))
  (is (= {:confirm-password "Passwords do not match."}
         (validation/register-errors
          {:email "user@example.com"
           :username "player_1"
           :password "password123"
           :confirm-password "password124"}))))

(deftest builds-reset-errors
  (is (= {} (validation/reset-errors
             {:password "password123" :confirm-password "password123"})))
  (is (= {:password "Password must be at least 8 characters."
          :confirm-password "Passwords do not match."}
         (validation/reset-errors
          {:password "short" :confirm-password "different"}))))
