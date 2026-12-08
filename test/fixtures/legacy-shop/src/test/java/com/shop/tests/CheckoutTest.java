package com.shop.tests;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Disabled;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.chrome.ChromeDriver;
import org.openqa.selenium.interactions.Actions;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.WebDriverWait;
import java.time.Duration;

@DisplayName("Checkout")
class CheckoutTest {
    private WebDriver driver;
    private final By shippingOption = By.id("shipping-express");

    @BeforeEach
    void start() {
        driver = new ChromeDriver();
        driver.get("https://shop.example.com/checkout");
    }

    @AfterEach
    void stop() {
        driver.quit();
    }

    @Test
    @Tag("smoke")
    @DisplayName("express shipping updates the total")
    void expressShipping() {
        new Actions(driver).moveToElement(driver.findElement(By.cssSelector(".shipping-help"))).perform();
        driver.findElement(shippingOption).click();
        assertTrue(driver.findElement(shippingOption).isSelected());
        new WebDriverWait(driver, Duration.ofSeconds(10))
            .until(ExpectedConditions.textToBePresentInElementLocated(By.id("order-total"), "$"));
        assertThat(driver.findElement(By.id("order-total")).getText()).isEqualTo("$42.00");
        assertEquals("Express", driver.findElement(By.cssSelector(".shipping-summary")).getAttribute("data-method"));
    }

    @Test
    void continueShoppingLink() {
        driver.findElement(By.linkText("Continue shopping")).click();
        assertTrue(driver.getCurrentUrl().contains("/products"), "should land on products");
    }

    @Test
    @Disabled("flaky on CI")
    void placeOrder() {
        driver.findElement(By.xpath("//button[normalize-space()='Place order']")).click();
        assertTrue(driver.findElement(By.cssSelector(".order-confirmation")).isDisplayed());
    }
}
