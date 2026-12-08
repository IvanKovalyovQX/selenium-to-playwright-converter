package com.shop.tests;

import com.shop.support.BaseTest;
import java.time.Duration;
import org.openqa.selenium.By;
import org.openqa.selenium.support.ui.ExpectedConditions;
import org.openqa.selenium.support.ui.WebDriverWait;
import org.testng.Assert;
import org.testng.annotations.Test;

public class CartTest extends BaseTest {

    @Test
    public void addEmptyCoupon() {
        driver.get("https://shop.example.com/cart");
        new WebDriverWait(driver, Duration.ofSeconds(10))
            .until(ExpectedConditions.visibilityOfElementLocated(By.id("apply-coupon")));
        driver.findElement(By.id("apply-coupon")).click();
        Assert.assertEquals(driver.findElement(By.cssSelector(".coupon-error")).getText(),
                            "Please enter a coupon");
    }

    @Test(groups = {"smoke"}, description = "Cart - apply invalid coupon")
    public void applyInvalidCoupon() throws InterruptedException {
        driver.get(BASE_URL + "/cart");
        driver.findElement(By.name("coupon")).sendKeys("NOPE-2024");
        Thread.sleep(1000);
        driver.findElement(By.id("apply-coupon")).click();
        WebDriverWait wait = new WebDriverWait(driver, Duration.ofSeconds(15));
        wait.until(ExpectedConditions.invisibilityOfElementLocated(By.cssSelector(".spinner")));
        Assert.assertEquals(driver.findElement(By.cssSelector(".coupon-error")).getText(), "Coupon is not valid");
        Assert.assertTrue(driver.findElements(By.cssSelector(".cart-item")).size() > 0, "cart must keep items");
    }
}
